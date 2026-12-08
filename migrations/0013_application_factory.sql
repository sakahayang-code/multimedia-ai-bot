CREATE TABLE IF NOT EXISTS application_factory_projects (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL DEFAULT 'admin',
  project_name TEXT NOT NULL,
  target_hosting TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'blueprint_ready',
  plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_application_factory_projects_created ON application_factory_projects(created_at DESC);
