CREATE TABLE generation_runs (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 status varchar(16) NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','RUNNING','COMPLETED','FAILED','APPROVED')),
 requested_by uuid NOT NULL,
 parameters jsonb NOT NULL,
 source_snapshot jsonb NOT NULL,
 source_sha256 varchar(64) NOT NULL,
 timeout_ms integer NOT NULL CHECK(timeout_ms BETWEEN 1 AND 300000),
 owner_token uuid,
 lease_until timestamptz,
 error varchar(500),
 created_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 finished_at timestamptz,
 approved_at timestamptz,
 approved_by uuid,
 applied_count integer,
 CHECK(status <> 'RUNNING' OR (owner_token IS NOT NULL AND lease_until IS NOT NULL AND started_at IS NOT NULL)),
 CHECK(status <> 'APPROVED' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL AND applied_count IS NOT NULL))
);
CREATE INDEX generation_runs_queue_idx ON generation_runs(created_at,id) WHERE status='QUEUED';
CREATE INDEX generation_runs_lease_idx ON generation_runs(lease_until) WHERE status='RUNNING';
CREATE TABLE proposals (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 generation_run_id uuid NOT NULL UNIQUE REFERENCES generation_runs(id) ON DELETE RESTRICT,
 result jsonb NOT NULL,
 metrics jsonb NOT NULL,
 feasible boolean NOT NULL,
 cost double precision NOT NULL CHECK(cost >= 0 AND cost < 'Infinity'::float8),
 result_sha256 varchar(64) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION generation_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ROW(NEW.id,NEW.requested_by,NEW.parameters,NEW.source_snapshot,NEW.source_sha256,NEW.timeout_ms,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.requested_by,OLD.parameters,OLD.source_snapshot,OLD.source_sha256,OLD.timeout_ms,OLD.created_at)
 THEN RAISE EXCEPTION 'GENERATION_SOURCE_IMMUTABLE'; END IF;
 IF NOT (NEW.status=OLD.status OR (OLD.status='QUEUED' AND NEW.status='RUNNING')
   OR (OLD.status='RUNNING' AND NEW.status IN ('COMPLETED','FAILED'))
   OR (OLD.status='COMPLETED' AND NEW.status='APPROVED'))
 THEN RAISE EXCEPTION 'INVALID_GENERATION_TRANSITION'; END IF;
 IF OLD.status='APPROVED' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'APPROVED_GENERATION_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER generation_run_guard BEFORE UPDATE ON generation_runs FOR EACH ROW EXECUTE FUNCTION generation_run_guard();
CREATE FUNCTION immutable_generation_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'GENERATION_PROPOSAL_IMMUTABLE'; END $$;
CREATE TRIGGER immutable_generation_proposal BEFORE UPDATE OR DELETE ON proposals FOR EACH ROW EXECUTE FUNCTION immutable_generation_proposal();
