CREATE TABLE IF NOT EXISTS user_pdr_progress (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  sync_code TEXT NOT NULL,
  principle_id TEXT NOT NULL,
  mastery_score INTEGER DEFAULT 0 CHECK (mastery_score >= 0 AND mastery_score <= 100),
  attempts_count INTEGER DEFAULT 0,
  errors_count INTEGER DEFAULT 0,
  last_practiced_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(sync_code, principle_id)
);

CREATE INDEX IF NOT EXISTS idx_progress_sync_code ON user_pdr_progress(sync_code);
ALTER TABLE user_pdr_progress ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all operations for sync_code" ON user_pdr_progress;
CREATE POLICY "Allow all operations for sync_code" ON user_pdr_progress
  FOR ALL USING (true) WITH CHECK (true);
