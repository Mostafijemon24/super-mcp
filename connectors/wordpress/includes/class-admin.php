<?php
if (!defined('ABSPATH')) {
    exit;
}

/**
 * Minimal admin screen to pair the site. The connector secret is never rendered.
 */
class Super_MCP_Admin
{
    public function register_menu(): void
    {
        add_options_page(
            'Super MCP Connector',
            'Super MCP',
            'manage_options',
            'super-mcp-connector',
            [$this, 'render']
        );
    }

    public function render(): void
    {
        if (!current_user_can('manage_options')) {
            return;
        }
        $pairing = new Super_MCP_Pairing();
        $paired  = $pairing->is_paired();
        $notice  = isset($_GET['smcp_msg']) ? sanitize_text_field(wp_unslash($_GET['smcp_msg'])) : '';
        ?>
        <div class="wrap">
            <h1>Super MCP Connector</h1>
            <?php if ($notice !== '') : ?>
                <div class="notice notice-info"><p><?php echo esc_html($notice); ?></p></div>
            <?php endif; ?>
            <p>Status:
                <strong><?php echo $paired ? 'Paired' : 'Not paired'; ?></strong>
            </p>
            <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>">
                <input type="hidden" name="action" value="super_mcp_pair" />
                <?php wp_nonce_field('super_mcp_pair_action', 'super_mcp_pair_nonce'); ?>
                <table class="form-table">
                    <tr>
                        <th><label for="smcp_gateway">Super MCP Gateway URL</label></th>
                        <td><input name="smcp_gateway" id="smcp_gateway" type="url" class="regular-text"
                                   placeholder="https://mcp.example.com" required /></td>
                    </tr>
                    <tr>
                        <th><label for="smcp_token">One-time pairing code</label></th>
                        <td><input name="smcp_token" id="smcp_token" type="text" class="regular-text"
                                   autocomplete="off" required /></td>
                    </tr>
                </table>
                <?php submit_button($paired ? 'Re-pair site' : 'Pair site'); ?>
            </form>
        </div>
        <?php
    }

    public function handle_pair_submit(): void
    {
        if (!current_user_can('manage_options')) {
            wp_die('Insufficient permissions.');
        }
        check_admin_referer('super_mcp_pair_action', 'super_mcp_pair_nonce');

        $token   = isset($_POST['smcp_token']) ? sanitize_text_field(wp_unslash($_POST['smcp_token'])) : '';
        $gateway = isset($_POST['smcp_gateway']) ? esc_url_raw(wp_unslash($_POST['smcp_gateway'])) : '';

        $result = (new Super_MCP_Pairing())->complete_pairing($token, $gateway);

        wp_safe_redirect(add_query_arg(
            'smcp_msg',
            rawurlencode($result['message']),
            admin_url('options-general.php?page=super-mcp-connector')
        ));
        exit;
    }
}
