-- Remove AI Application Factory data after the feature is retired.
DELETE FROM settings
WHERE key IN ('application_factory_plan_ms', 'application_factory_build_ms');

DROP TABLE IF EXISTS application_factory_builds;
DROP TABLE IF EXISTS application_factory_projects;
