<?php
if (!defined('ABSPATH')) {
    exit;
}

/**
 * Replay protection via WordPress transients. A nonce is accepted at most once
 * within its TTL. Using transients means object-cache / DB persistence survives
 * process restarts, unlike in-memory state.
 */
class Super_MCP_Nonce_Store
{
    private const PREFIX = 'smcp_nonce_';

    public function reserve(string $nonce, int $ttl_seconds): bool
    {
        $key = self::PREFIX . hash('sha256', $nonce);
        if (get_transient($key) !== false) {
            return false; // already seen → replay
        }
        set_transient($key, 1, $ttl_seconds);
        return true;
    }
}
