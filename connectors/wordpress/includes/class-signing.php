<?php
if (!defined('ABSPATH')) {
    exit;
}

/**
 * HMAC signing/verification. Canonicalization MUST match the TypeScript
 * `@super-mcp/connector-protocol` byte-for-byte.
 */
class Super_MCP_Signing
{
    const REQUEST_DOMAIN  = 'SMCP/1/REQUEST';
    const RESPONSE_DOMAIN = 'SMCP/1/RESPONSE';
    const MAX_SKEW        = 300; // seconds

    public static function base64url(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    public static function body_hash(string $raw): string
    {
        return hash('sha256', $raw); // hex, matches sha256Hex
    }

    public static function sign(string $secret, string $canonical): string
    {
        return self::base64url(hash_hmac('sha256', $canonical, $secret, true));
    }

    private static function request_canonical(array $p): string
    {
        return implode("\n", [
            self::REQUEST_DOMAIN,
            $p['version'],
            strtoupper($p['method']),
            $p['path'],
            $p['connectionId'],
            (string) $p['timestamp'],
            $p['nonce'],
            $p['bodyHash'],
        ]);
    }

    private static function response_canonical(array $p): string
    {
        return implode("\n", [
            self::RESPONSE_DOMAIN,
            $p['version'],
            $p['connectionId'],
            (string) $p['timestamp'],
            $p['requestNonce'],
            (string) $p['status'],
            $p['bodyHash'],
        ]);
    }

    /**
     * Verify an inbound request. Returns the request nonce on success or throws.
     *
     * @throws Super_MCP_Auth_Exception
     */
    public static function verify_request(string $secret, string $method, string $path, array $headers, string $raw_body, Super_MCP_Nonce_Store $nonces): string
    {
        $version   = $headers['x-smcp-version']   ?? '';
        $conn      = $headers['x-smcp-connection'] ?? '';
        $timestamp = $headers['x-smcp-timestamp'] ?? '';
        $nonce     = $headers['x-smcp-nonce']     ?? '';
        $signature = $headers['x-smcp-signature'] ?? '';

        if ($version === '') {
            throw new Super_MCP_Auth_Exception('missing version');
        }
        if ($version !== SUPER_MCP_PROTOCOL_VERSION) {
            throw new Super_MCP_Auth_Exception('unsupported protocol version', 'UPGRADE_REQUIRED');
        }
        if ($conn === '' || $timestamp === '' || $nonce === '' || $signature === '') {
            throw new Super_MCP_Auth_Exception('missing signature headers');
        }
        if (abs(time() - (int) $timestamp) > self::MAX_SKEW) {
            throw new Super_MCP_Auth_Exception('timestamp outside window');
        }

        $canonical = self::request_canonical([
            'version'      => $version,
            'method'       => $method,
            'path'         => $path,
            'connectionId' => $conn,
            'timestamp'    => $timestamp,
            'nonce'        => $nonce,
            'bodyHash'     => self::body_hash($raw_body),
        ]);
        $expected = self::sign($secret, $canonical);
        if (!hash_equals($expected, $signature)) {
            throw new Super_MCP_Auth_Exception('invalid signature');
        }

        // Reserve nonce only after signature is proven valid.
        if (!$nonces->reserve($nonce, self::MAX_SKEW * 2)) {
            throw new Super_MCP_Auth_Exception('replayed nonce');
        }
        return $nonce;
    }

    /**
     * Sign an OUTBOUND request (connector → gateway, e.g. heartbeat). Returns the
     * signed headers for the given raw body.
     */
    public static function sign_outbound(string $secret, string $conn, string $method, string $path, string $raw_body): array
    {
        $timestamp = time();
        $nonce     = self::base64url(random_bytes(18));
        $canonical = self::request_canonical([
            'version'      => SUPER_MCP_PROTOCOL_VERSION,
            'method'       => $method,
            'path'         => $path,
            'connectionId' => $conn,
            'timestamp'    => $timestamp,
            'nonce'        => $nonce,
            'bodyHash'     => self::body_hash($raw_body),
        ]);
        return [
            'content-type'      => 'application/json',
            'x-smcp-version'    => SUPER_MCP_PROTOCOL_VERSION,
            'x-smcp-connection' => $conn,
            'x-smcp-timestamp'  => (string) $timestamp,
            'x-smcp-nonce'      => $nonce,
            'x-smcp-signature'  => self::sign($secret, $canonical),
        ];
    }

    /** Build signed response headers for a given body + request nonce. */
    public static function sign_response(string $secret, string $conn, string $request_nonce, int $status, string $raw_body): array
    {
        $timestamp = time();
        $canonical = self::response_canonical([
            'version'      => SUPER_MCP_PROTOCOL_VERSION,
            'connectionId' => $conn,
            'timestamp'    => $timestamp,
            'requestNonce' => $request_nonce,
            'status'       => $status,
            'bodyHash'     => self::body_hash($raw_body),
        ]);
        return [
            'x-smcp-version'    => SUPER_MCP_PROTOCOL_VERSION,
            'x-smcp-connection' => $conn,
            'x-smcp-timestamp'  => (string) $timestamp,
            'x-smcp-signature'  => self::sign($secret, $canonical),
        ];
    }
}

class Super_MCP_Auth_Exception extends Exception
{
    public string $error_code;
    public function __construct(string $message, string $error_code = 'UNAUTHORIZED')
    {
        parent::__construct($message);
        $this->error_code = $error_code;
    }
}
