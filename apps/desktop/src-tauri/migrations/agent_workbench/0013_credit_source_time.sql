-- 记录 MiniMax 积分缓存的真实 HTTP 响应时间，避免用入库时间覆盖或误导数据时间。
ALTER TABLE agent_minimax_grants ADD COLUMN source_observed_at INTEGER;
