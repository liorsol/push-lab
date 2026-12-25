CREATE TABLE push_installs (id TEXT PRIMARY KEY, nickname TEXT NOT NULL, platform TEXT NOT NULL, user_agent TEXT, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE push_messages (id TEXT PRIMARY KEY, experiment TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, options TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE push_events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, message_id TEXT, install_id TEXT, detail TEXT);
CREATE INDEX push_events_message ON push_events (message_id);
CREATE TABLE push_results (experiment TEXT NOT NULL, install_id TEXT NOT NULL, verdict TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, PRIMARY KEY (experiment, install_id)) WITHOUT ROWID;
CREATE TABLE push_write_budget (day TEXT PRIMARY KEY, rows INTEGER NOT NULL) WITHOUT ROWID;
