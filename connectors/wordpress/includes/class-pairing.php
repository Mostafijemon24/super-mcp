<?php
if (!defined('ABSPATH')) {
    exit;
}

/**
 * Pairing + heartbeat (connector → gateway).
 *
 * Pairing is a ONE-TIME bootstrap: the site owner pastes a short-lived code
 * (shown once in the Super MCP dashboard) into this plugin. The plugin exchanges
 * it for a durable connector secret over HTTPS. The durable secret is NEVER
 * copy-pasted by a human and is never displayed again.
 */
class Super_MCP_Pairing
{
    const HEARTBEAT_PATH = '/connector/v1/heartbeat';
    const PAIR_PATH      = '/connector/v1/pair';

    /** @return array{ok:bool,message:string} */
    public function complete_pairing(string $token, string $gateway_url): array
    {
        $gateway_url = untrailingslashit(trim($gateway_url));
        if ($gateway_url === '' || !str_starts_with($gateway_url, 'https://')) {
            return ['ok' => false, 'message' => 'Gateway URL must be https.'];
        }

        $payload = [
            'token' => $token,
            'site'  => [
                'connectorVersion' => SUPER_MCP_CONNECTOR_VERSION,
                'wpVersion'        => get_bloginfo('version'),
                'phpVersion'       => PHP_VERSION,
                'siteIdentity'     => hash('sha256', home_url()),
            ],
        ];

        $res = wp_remote_post($gateway_url . self::PAIR_PATH, [
            'timeout' => 20,
            'headers' => ['Content-Type' => 'application/json'],
            'body'    => wp_json_encode($payload),
        ]);

        if (is_wp_error($res)) {
            return ['ok' => false, 'message' => $res->get_error_message()];
        }
        $code = wp_remote_retrieve_response_code($res);
        $body = json_decode(wp_remote_retrieve_body($res), true);
        if ($code !== 200 || !is_array($body) || empty($body['secret']) || empty($body['connectionId'])) {
            $msg = is_array($body) && isset($body['error']['message']) ? $body['error']['message'] : "Pairing failed (HTTP {$code}).";
            return ['ok' => false, 'message' => $msg];
        }

        update_option('super_mcp_gateway_url', $gateway_url, false);
        update_option('super_mcp_connection_id', (string) $body['connectionId'], false);
        update_option('super_mcp_secret', (string) $body['secret'], false); // stored, never displayed
        update_option('super_mcp_protocol_version', (string) ($body['protocolVersion'] ?? SUPER_MCP_PROTOCOL_VERSION), false);

        return ['ok' => true, 'message' => 'Paired successfully.'];
    }

    public function send_heartbeat(): void
    {
        $secret  = (string) get_option('super_mcp_secret', '');
        $conn    = (string) get_option('super_mcp_connection_id', '');
        $gateway = (string) get_option('super_mcp_gateway_url', '');
        if ($secret === '' || $conn === '' || $gateway === '') {
            return;
        }

        $raw = wp_json_encode(['connectorVersion' => SUPER_MCP_CONNECTOR_VERSION]);
        $headers = Super_MCP_Signing::sign_outbound($secret, $conn, 'POST', self::HEARTBEAT_PATH, $raw);
        $headers['x-smcp-connection-id'] = $conn; // convenience lookup for the gateway

        wp_remote_post(untrailingslashit($gateway) . self::HEARTBEAT_PATH, [
            'timeout' => 15,
            'headers' => $headers,
            'body'    => $raw,
        ]);
    }

    public function is_paired(): bool
    {
        return get_option('super_mcp_secret', '') !== '' && get_option('super_mcp_connection_id', '') !== '';
    }
}
