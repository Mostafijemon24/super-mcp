<?php
if (!defined('ABSPATH')) {
    exit;
}

/**
 * REST endpoint that receives signed op-dispatch requests from the Super MCP
 * server. Authentication is the HMAC signature — not WP cookies/nonces — because
 * the caller is a server, not a browser session.
 */
class Super_MCP_Rest
{
    public function register_routes(): void
    {
        register_rest_route('super-mcp/v1', '/execute', [
            'methods'             => 'POST',
            'permission_callback' => '__return_true', // auth handled by HMAC below
            'callback'            => [$this, 'execute'],
        ]);
    }

    public function execute(WP_REST_Request $request)
    {
        $secret = (string) get_option('super_mcp_secret', '');
        $conn   = (string) get_option('super_mcp_connection_id', '');
        if ($secret === '' || $conn === '') {
            return $this->raw(503, ['ok' => false, 'error' => ['code' => 'UNPAIRED', 'message' => 'connector not paired']], null, '');
        }

        $raw_body = $request->get_body();
        $headers  = $this->lower_headers($request->get_headers());
        $path     = '/wp-json/super-mcp/v1/execute';

        try {
            $nonce = Super_MCP_Signing::verify_request($secret, 'POST', $path, $headers, $raw_body, new Super_MCP_Nonce_Store());
        } catch (Super_MCP_Auth_Exception $e) {
            // Unsigned/invalid → 401, no signed body (attacker gets nothing useful).
            return $this->raw(401, ['ok' => false, 'error' => ['code' => $e->error_code, 'message' => 'unauthorized']], null, '');
        }

        $status = 200;
        try {
            $decoded = json_decode($raw_body, true);
            $op      = is_array($decoded) && isset($decoded['op']) ? (string) $decoded['op'] : '';
            $params  = is_array($decoded) && isset($decoded['params']) && is_array($decoded['params']) ? $decoded['params'] : [];
            $data    = (new Super_MCP_Operations())->dispatch($op, $params);
            $body    = ['ok' => true, 'data' => $data];
        } catch (Super_MCP_Op_Exception $e) {
            $status = 400;
            $body   = ['ok' => false, 'error' => ['code' => $e->error_code, 'message' => $e->getMessage()]];
        } catch (Throwable $e) {
            $status = 500;
            $body   = ['ok' => false, 'error' => ['code' => 'INTERNAL', 'message' => 'internal error']];
        }

        return $this->raw($status, $body, $nonce, $secret, $conn);
    }

    /**
     * Emit a (optionally signed) JSON response with EXACT-BODY integrity
     * (Phase 8.5). The HMAC covers the precise bytes we transmit, so we must emit
     * those exact bytes. WordPress would otherwise re-serialize the response data
     * (changing escaping/ordering) and break the signature. We therefore hook
     * `rest_pre_serve_request` to write the raw JSON we hashed.
     */
    private function raw(int $status, array $body, ?string $request_nonce, string $secret, string $conn = '')
    {
        $raw = wp_json_encode($body);

        $headers = ['Content-Type' => 'application/json'];
        if ($request_nonce !== null && $secret !== '') {
            $headers = array_merge(
                $headers,
                Super_MCP_Signing::sign_response($secret, $conn, $request_nonce, $status, $raw)
            );
        }

        add_filter('rest_pre_serve_request', function ($served, $result, WP_REST_Request $request) use ($raw, $status, $headers) {
            if ($request->get_route() !== '/super-mcp/v1/execute') {
                return $served;
            }
            if (!headers_sent()) {
                status_header($status);
                foreach ($headers as $name => $value) {
                    header($name . ': ' . $value);
                }
            }
            echo $raw; // exact bytes that were hashed + signed
            return true; // mark the request as served
        }, 10, 3);

        // The real payload is emitted by the filter above; this is a placeholder.
        return new WP_REST_Response(null, $status);
    }

    private function lower_headers(array $headers): array
    {
        $out = [];
        foreach ($headers as $key => $value) {
            $out[strtolower($key)] = is_array($value) ? (string) ($value[0] ?? '') : (string) $value;
        }
        return $out;
    }
}
