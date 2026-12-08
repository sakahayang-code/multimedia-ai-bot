CREATE TABLE IF NOT EXISTS application_factory_builds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES application_factory_projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'build_ready',
  files_json TEXT NOT NULL,
  scan_json TEXT NOT NULL,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_application_factory_builds_project_created
  ON application_factory_builds(project_id, created_at DESC);
