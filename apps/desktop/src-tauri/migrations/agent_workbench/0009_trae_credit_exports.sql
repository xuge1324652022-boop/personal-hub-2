-- 保存 TRAE 积分导出数据供本机汇总和去重。

CREATE TABLE agent_trae_credit_exports (
  profile_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY(profile_id, digest)
);
