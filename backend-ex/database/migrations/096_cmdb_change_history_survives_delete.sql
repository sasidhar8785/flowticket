-- cmdb_change_history.asset_id referenced cmdb_assets(id) ON DELETE CASCADE, so (a) the 'deleted' audit row the CMDB
-- service writes after removing an asset violated the foreign key (DELETE /api/v2/assets/:id answered 500 after the
-- asset was already gone) and (b) the whole history of a deleted asset vanished. An audit trail must outlive the
-- thing it describes: drop the foreign key and keep the rows.
ALTER TABLE cmdb_change_history DROP CONSTRAINT IF EXISTS cmdb_change_history_asset_id_fkey;
