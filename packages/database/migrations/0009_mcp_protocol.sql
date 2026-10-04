-- Phase 21 — protocol era recorded beside the negotiated version.
-- Credentials stay in the vault. These columns are negotiation metadata only.

ALTER TABLE mcp_federation_servers
  ADD COLUMN protocol_era text,
  ADD COLUMN sdk_version text,
  ADD COLUMN negotiated_at timestamptz;
