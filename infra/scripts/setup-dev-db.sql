-- Walletz Agent Studio — Dev Database Setup
-- Run as postgres superuser
-- Usage: psql -h 127.0.0.1 -p 5432 -U postgres -f setup-dev-db.sql

-- Create user if not exists, then reset password to match drizzle config default
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'walletz') THEN
    CREATE ROLE walletz WITH LOGIN PASSWORD 'walletz_dev_password';
    RAISE NOTICE 'Created role walletz';
  ELSE
    ALTER ROLE walletz WITH LOGIN PASSWORD 'walletz_dev_password';
    RAISE NOTICE 'Reset password for existing role walletz';
  END IF;
END
$$;

-- Create database if not exists
SELECT 'CREATE DATABASE walletz_dev OWNER walletz'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'walletz_dev')\gexec

-- Grant all privileges
GRANT ALL PRIVILEGES ON DATABASE walletz_dev TO walletz;

-- Create extensions in walletz_dev (requires superuser)
\c walletz_dev
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS vector;

-- Grant schema privileges
GRANT ALL ON SCHEMA public TO walletz;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO walletz;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO walletz;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO walletz;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO walletz;

\c postgres
SELECT 'Setup complete. User walletz ready for walletz_dev on port 5432' AS status;
