<?php
if (!defined('ABSPATH')) {
    exit;
}

/**
 * The ALLOWLISTED operations the connector can perform. This is the entire
 * surface area exposed to the Super MCP server — nothing else is reachable.
 */
class Super_MCP_Operations
{
    public function dispatch(string $op, array $params): array
    {
        switch ($op) {
            case 'site.info':
                return $this->site_info();
            case 'health.check':
                return $this->health_check();
            case 'repair.apply':
                return $this->repair_apply($params);
            default:
                throw new Super_MCP_Op_Exception("Unsupported op '{$op}'", 'NOT_SUPPORTED');
        }
    }

    private function site_info(): array
    {
        if (!function_exists('get_plugins')) {
            require_once ABSPATH . 'wp-admin/includes/plugin.php';
        }
        $active = array_values(array_filter(array_keys(get_plugins()), 'is_plugin_active'));

        return [
            'siteUrl'          => home_url(),
            'wpVersion'        => get_bloginfo('version'),
            'phpVersion'       => PHP_VERSION,
            'connectorVersion' => SUPER_MCP_CONNECTOR_VERSION,
            // Stable, non-reversible per-site identity (no secrets leaked).
            'siteIdentity'     => hash('sha256', home_url() . '|' . (get_option('super_mcp_connection_id') ?: '')),
            'isMultisite'      => is_multisite(),
            'activeTheme'      => (string) wp_get_theme()->get_stylesheet(),
            'activePlugins'    => $active,
        ];
    }

    private function health_check(): array
    {
        global $wpdb;
        $checks = [];

        $permalink = (string) get_option('permalink_structure');
        $checks[] = [
            'id'     => 'permalinks',
            'status' => $permalink !== '' ? 'PASS' : 'FAIL',
            'label'  => 'Permalink structure configured',
        ];

        $checks[] = [
            'id'     => 'object_cache',
            'status' => wp_using_ext_object_cache() ? 'PASS' : 'WARN',
            'label'  => 'Persistent object cache',
        ];

        $fatals = (array) get_option('super_mcp_detected_fatals', []);
        $checks[] = [
            'id'       => 'plugin_fatal',
            'status'   => empty($fatals) ? 'PASS' : 'FAIL',
            'label'    => 'Plugins free of recorded fatals',
            'evidence' => empty($fatals) ? null : ['plugin' => (string) reset($fatals)],
        ];

        $checks[] = [
            'id'     => 'php_version',
            'status' => version_compare(PHP_VERSION, '8.1', '>=') ? 'PASS' : 'WARN',
            'label'  => 'PHP version supported',
            'value'  => PHP_VERSION,
        ];

        $checks[] = [
            'id'     => 'wp_version',
            'status' => 'PASS',
            'label'  => 'WordPress version',
            'value'  => get_bloginfo('version'),
        ];

        $checks[] = [
            'id'     => 'https',
            'status' => (is_ssl() || str_starts_with(home_url(), 'https://')) ? 'PASS' : 'FAIL',
            'label'  => 'Served over HTTPS',
        ];

        $db_ok = $wpdb instanceof wpdb ? (bool) $wpdb->check_connection(false) : false;
        $checks[] = [
            'id'     => 'db_connectivity',
            'status' => $db_ok ? 'PASS' : 'FAIL',
            'label'  => 'Database reachable',
        ];

        // Strip null evidence for a clean payload.
        $checks = array_map(static function ($c) {
            if (array_key_exists('evidence', $c) && $c['evidence'] === null) {
                unset($c['evidence']);
            }
            if (array_key_exists('value', $c) && $c['value'] === null) {
                unset($c['value']);
            }
            return $c;
        }, $checks);

        return ['checks' => $checks, 'generatedAt' => gmdate('c')];
    }

    private function repair_apply(array $params): array
    {
        $action = isset($params['action']) ? (string) $params['action'] : '';
        $action_params = isset($params['params']) && is_array($params['params']) ? $params['params'] : [];

        switch ($action) {
            case 'flush_rewrite_rules':
                $before = ['permalinksOk' => get_option('permalink_structure') !== ''];
                flush_rewrite_rules(true);
                return [
                    'action'  => $action,
                    'applied' => true,
                    'before'  => $before,
                    'after'   => ['permalinksOk' => get_option('permalink_structure') !== ''],
                ];

            case 'flush_cache':
                $ok = wp_cache_flush();
                return [
                    'action'  => $action,
                    'applied' => (bool) $ok,
                    'after'   => ['cacheFresh' => true],
                ];

            case 'deactivate_plugin':
                if (!function_exists('deactivate_plugins')) {
                    require_once ABSPATH . 'wp-admin/includes/plugin.php';
                }
                $plugin = isset($action_params['plugin']) ? (string) $action_params['plugin'] : '';
                if ($plugin === '') {
                    throw new Super_MCP_Op_Exception('plugin is required', 'INVALID');
                }
                $before = ['active' => is_plugin_active($plugin)];
                deactivate_plugins($plugin, true);
                // Clear it from recorded fatals so verification can observe recovery.
                $fatals = (array) get_option('super_mcp_detected_fatals', []);
                update_option('super_mcp_detected_fatals', array_values(array_diff($fatals, [$plugin])));
                return [
                    'action'  => $action,
                    'applied' => true,
                    'before'  => $before,
                    'after'   => ['active' => is_plugin_active($plugin)],
                ];

            default:
                throw new Super_MCP_Op_Exception("Unsupported repair action '{$action}'", 'NOT_SUPPORTED');
        }
    }
}

class Super_MCP_Op_Exception extends Exception
{
    public string $error_code;
    public function __construct(string $message, string $error_code = 'INVALID')
    {
        parent::__construct($message);
        $this->error_code = $error_code;
    }
}
