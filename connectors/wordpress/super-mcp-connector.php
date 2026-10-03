<?php
/**
 * Plugin Name:       Super MCP Connector
 * Description:       Thin, secure bridge that lets a Super MCP server inspect and repair this site. Contains NO AI logic and performs ONLY a fixed, allowlisted set of operations.
 * Version:           1.0.0
 * Requires at least: 6.2
 * Requires PHP:      8.1
 * Author:            Super MCP
 * License:           GPL-2.0-or-later
 *
 * SECURITY MODEL (§8):
 *  - The connector is a DUMB executor. All intelligence (diagnosis, planning,
 *    verification) lives in the Super MCP server, never here.
 *  - Every inbound request is HMAC-verified (constant-time), timestamp-bounded,
 *    and nonce-replay-protected before any action runs.
 *  - There is NO arbitrary PHP eval, shell execution, arbitrary SQL, arbitrary
 *    filesystem write, or generic HTTP proxy. Only the operations in
 *    class-operations.php can run.
 *  - The shared secret and connection id are established via one-time pairing and
 *    stored in wp_options; the secret is never logged or echoed.
 */

if (!defined('ABSPATH')) {
    exit;
}

define('SUPER_MCP_CONNECTOR_VERSION', '1.0.0');
define('SUPER_MCP_PROTOCOL_VERSION', '1');
define('SUPER_MCP_DIR', plugin_dir_path(__FILE__));

require_once SUPER_MCP_DIR . 'includes/class-signing.php';
require_once SUPER_MCP_DIR . 'includes/class-nonce-store.php';
require_once SUPER_MCP_DIR . 'includes/class-operations.php';
require_once SUPER_MCP_DIR . 'includes/class-rest.php';
require_once SUPER_MCP_DIR . 'includes/class-pairing.php';
require_once SUPER_MCP_DIR . 'includes/class-admin.php';

add_action('rest_api_init', function () {
    (new Super_MCP_Rest())->register_routes();
});

add_action('admin_menu', function () {
    (new Super_MCP_Admin())->register_menu();
});

add_action('admin_post_super_mcp_pair', function () {
    (new Super_MCP_Admin())->handle_pair_submit();
});

// Lightweight heartbeat so the server knows the connector is alive (signed).
add_action('super_mcp_heartbeat_event', function () {
    (new Super_MCP_Pairing())->send_heartbeat();
});

register_activation_hook(__FILE__, function () {
    if (!wp_next_scheduled('super_mcp_heartbeat_event')) {
        wp_schedule_event(time() + 300, 'hourly', 'super_mcp_heartbeat_event');
    }
});

register_deactivation_hook(__FILE__, function () {
    wp_clear_scheduled_hook('super_mcp_heartbeat_event');
});
