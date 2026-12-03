DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_meter') THEN
    CREATE ROLE automatecli_meter NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_meter' AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Existing metering role has unsafe privileges';
  END IF;
END $$;
GRANT USAGE ON SCHEMA automatecli TO automatecli_meter;
GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

CREATE TABLE automatecli.usage_budget_settings (
  id integer PRIMARY KEY CHECK(id=1),
  paid_enabled boolean NOT NULL DEFAULT false,
  cap_microunits bigint NOT NULL DEFAULT 0 CHECK(cap_microunits BETWEEN 0 AND 9007199254740991),
  admission_sequence bigint NOT NULL DEFAULT 0
);
INSERT INTO automatecli.usage_budget_settings(id) VALUES(1);
CREATE TABLE automatecli.usage_tenant_caps (
  tenant_id uuid PRIMARY KEY REFERENCES automatecli.tenants(id),
  cap_microunits bigint NOT NULL CHECK(cap_microunits BETWEEN 0 AND 9007199254740991)
);
CREATE TABLE automatecli.usage_reservations (
  job_id uuid PRIMARY KEY,tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,
  reservation_id uuid NOT NULL UNIQUE,
  limit_microunits bigint NOT NULL CHECK(limit_microunits BETWEEN 0 AND 9007199254740991),
  pending_microunits bigint NOT NULL DEFAULT 0 CHECK(pending_microunits BETWEEN 0 AND limit_microunits),
  settled_microunits numeric(24,0) NOT NULL DEFAULT 0 CHECK(settled_microunits>=0),
  closed boolean NOT NULL DEFAULT false,
  exposure_microunits numeric(24,0) GENERATED ALWAYS AS
    (greatest(CASE WHEN closed THEN 0 ELSE limit_microunits END, pending_microunits+settled_microunits)) STORED,
  FOREIGN KEY(tenant_id,workspace_id,job_id) REFERENCES automatecli.jobs(tenant_id,workspace_id,id)
);
CREATE INDEX usage_reservation_exposure ON automatecli.usage_reservations(tenant_id) INCLUDE(exposure_microunits) WHERE exposure_microunits>0;
CREATE TABLE automatecli.usage_operations (
  id uuid PRIMARY KEY,tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,job_id uuid NOT NULL,attempt_id uuid NOT NULL,
  lease_id uuid NOT NULL,fence bigint NOT NULL CHECK(fence BETWEEN 1 AND 9007199254740991),
  kind text NOT NULL CHECK(kind IN ('model','compute','storage')),
  source_id text NOT NULL CHECK(source_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  payer text NOT NULL CHECK(payer IN ('platform','customer','none')),
  max_microunits bigint NOT NULL CHECK(max_microunits BETWEEN 0 AND 9007199254740991 AND (payer='platform')=(max_microunits>0)),
  platform_microunits bigint CHECK(platform_microunits BETWEEN 0 AND 9007199254740991 AND (payer='platform' OR platform_microunits=0)),
  input_tokens bigint CHECK(input_tokens BETWEEN 0 AND 9007199254740991),
  output_tokens bigint CHECK(output_tokens BETWEEN 0 AND 9007199254740991),
  compute_ms bigint CHECK(compute_ms BETWEEN 0 AND 9007199254740991),
  storage_bytes bigint CHECK(storage_bytes BETWEEN 0 AND 9007199254740991),
  outcome text NOT NULL DEFAULT 'unknown' CHECK(outcome IN ('unknown','reported','confirmed_no_charge')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(), settled_at timestamptz,
  receipt_digest text CHECK(receipt_digest ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY(tenant_id,workspace_id,job_id,attempt_id) REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id),
  CHECK(CASE outcome
    WHEN 'unknown' THEN settled_at IS NULL AND receipt_digest IS NULL AND platform_microunits IS NULL AND num_nonnulls(input_tokens,output_tokens,compute_ms,storage_bytes)=0
    WHEN 'confirmed_no_charge' THEN settled_at IS NOT NULL AND receipt_digest IS NOT NULL AND platform_microunits IS NOT DISTINCT FROM 0 AND num_nonnulls(input_tokens,output_tokens,compute_ms,storage_bytes)=0
    ELSE settled_at IS NOT NULL AND receipt_digest IS NOT NULL AND platform_microunits IS NOT NULL AND CASE kind
      WHEN 'model' THEN input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND compute_ms IS NULL AND storage_bytes IS NULL
      WHEN 'compute' THEN compute_ms IS NOT NULL AND num_nonnulls(input_tokens,output_tokens,storage_bytes)=0
      WHEN 'storage' THEN storage_bytes IS NOT NULL AND num_nonnulls(input_tokens,output_tokens,compute_ms)=0
    END
  END)
);
CREATE INDEX usage_operations_job ON automatecli.usage_operations(job_id,started_at,id);
CREATE INDEX usage_operations_unresolved ON automatecli.usage_operations(started_at,id) WHERE outcome='unknown';
CREATE UNIQUE INDEX usage_operations_receipt ON automatecli.usage_operations(kind,source_id,receipt_digest) WHERE receipt_digest IS NOT NULL;

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['usage_budget_settings','usage_tenant_caps','usage_reservations','usage_operations'] LOOP
    EXECUTE format('ALTER TABLE automatecli.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE automatecli.%I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('CREATE POLICY metering_control ON automatecli.%I TO automatecli_control USING (true) WITH CHECK (true)',table_name);
  END LOOP;
END $$;
GRANT SELECT ON automatecli.usage_budget_settings,automatecli.usage_tenant_caps,automatecli.usage_reservations,automatecli.usage_operations TO automatecli_control;
GRANT UPDATE(admission_sequence,paid_enabled) ON automatecli.usage_budget_settings TO automatecli_control;
GRANT INSERT,UPDATE ON automatecli.usage_reservations,automatecli.usage_operations TO automatecli_control;
CREATE POLICY metering_service_read ON automatecli.usage_operations FOR SELECT TO automatecli_meter USING (true);
CREATE POLICY metering_service_read ON automatecli.usage_reservations FOR SELECT TO automatecli_meter USING (true);
GRANT SELECT ON automatecli.usage_operations,automatecli.usage_reservations TO automatecli_meter;

-- Existing releases only admitted zero-cost jobs. A missing/invalid historical
-- budget fails this migration instead of silently manufacturing authority.
INSERT INTO automatecli.usage_reservations(job_id,tenant_id,workspace_id,reservation_id,limit_microunits,closed)
  SELECT id,tenant_id,workspace_id,(job_json#>>'{budget,reservationId}')::uuid,
    CASE WHEN job_json#>>'{budget,maxCostMicrounits}'='0' THEN 0 END,
    queue_status IN ('completed','failed','cancelled') FROM automatecli.jobs;

CREATE FUNCTION automatecli.track_job_usage_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE ceiling bigint; limits automatecli.usage_budget_settings%ROWTYPE; global_used numeric; tenant_used numeric; tenant_cap bigint;
BEGIN
  IF TG_OP='UPDATE' THEN
    UPDATE automatecli.usage_reservations SET closed=true WHERE job_id=NEW.id;
    RETURN NEW;
  END IF;
  ceiling := (NEW.job_json#>>'{budget,maxCostMicrounits}')::bigint;
  IF ceiling>0 THEN
    IF NEW.job_json#>>'{budget,currency}' IS DISTINCT FROM 'USD' THEN
      RAISE EXCEPTION USING ERRCODE='BG001',MESSAGE='Paid reservations require USD microunits';
    END IF;
    -- This row serializes admissions and any settlement that can increase exposure.
    UPDATE automatecli.usage_budget_settings SET admission_sequence=admission_sequence+1 WHERE id=1 RETURNING * INTO limits;
    IF limits.paid_enabled IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='BG001',MESSAGE='Paid execution is paused'; END IF;
    SELECT cap_microunits INTO tenant_cap FROM automatecli.usage_tenant_caps WHERE tenant_id=NEW.tenant_id;
    SELECT coalesce(sum(exposure_microunits),0),coalesce(sum(exposure_microunits) FILTER(WHERE tenant_id=NEW.tenant_id),0)
      INTO global_used,tenant_used FROM automatecli.usage_reservations WHERE exposure_microunits>0;
    IF global_used+ceiling>limits.cap_microunits OR tenant_used+ceiling>coalesce(tenant_cap,0) THEN
      RAISE EXCEPTION USING ERRCODE='BG001',MESSAGE='Spending cap exceeded';
    END IF;
  END IF;
  INSERT INTO automatecli.usage_reservations(job_id,tenant_id,workspace_id,reservation_id,limit_microunits)
    VALUES(NEW.id,NEW.tenant_id,NEW.workspace_id,(NEW.job_json#>>'{budget,reservationId}')::uuid,ceiling);
  RETURN NEW;
END $$;
CREATE TRIGGER meter_admit_job AFTER INSERT ON automatecli.jobs FOR EACH ROW EXECUTE FUNCTION automatecli.track_job_usage_reservation();
CREATE TRIGGER meter_close_job AFTER UPDATE OF queue_status ON automatecli.jobs FOR EACH ROW
  WHEN (OLD.queue_status NOT IN ('completed','failed','cancelled') AND NEW.queue_status IN ('completed','failed','cancelled'))
  EXECUTE FUNCTION automatecli.track_job_usage_reservation();

CREATE FUNCTION automatecli.begin_usage_operation(op uuid,job uuid,attempt uuid,lease uuid,fence_value bigint,operation_kind text,source text,funding text,ceiling bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE task automatecli.jobs%ROWTYPE; claim automatecli.job_attempts%ROWTYPE; previous automatecli.usage_operations%ROWTYPE; budget automatecli.usage_reservations%ROWTYPE;
BEGIN
  SELECT * INTO task FROM automatecli.jobs WHERE id=job FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='BG002',MESSAGE='Usage operation denied'; END IF;
  SELECT * INTO previous FROM automatecli.usage_operations WHERE id=op;
  IF FOUND THEN
    IF ROW(previous.job_id,previous.attempt_id,previous.lease_id,previous.fence,previous.kind,previous.source_id,previous.payer,previous.max_microunits)
      IS DISTINCT FROM ROW(job,attempt,lease,fence_value,operation_kind,source,funding,ceiling) THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Usage operation key was already used';
    END IF;
    RETURN false;
  END IF;
  SELECT * INTO claim FROM automatecli.job_attempts WHERE job_id=job AND id=attempt;
  IF task.queue_status NOT IN ('leased','running') OR task.cancellation_requested OR task.current_attempt_id IS DISTINCT FROM attempt OR task.fencing_token IS DISTINCT FROM fence_value
    OR claim.lease_id IS NULL OR claim.lease_id IS DISTINCT FROM lease OR claim.fencing_token IS DISTINCT FROM fence_value
    OR task.deadline_at<=clock_timestamp() OR claim.expires_at<=clock_timestamp()
    OR NOT automatecli.job_authority_current(job) OR NOT automatecli.worker_authority_current(claim.worker_id)
    OR (operation_kind='model' AND task.job_json#>>'{settings,modelRoute,id}' IS DISTINCT FROM source) THEN
    RAISE EXCEPTION USING ERRCODE='BG002',MESSAGE='Usage operation denied';
  END IF;
  IF funding='platform' THEN
    PERFORM 1 FROM automatecli.usage_budget_settings WHERE id=1 AND paid_enabled FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='BG001',MESSAGE='Paid execution is paused'; END IF;
  END IF;
  SELECT * INTO budget FROM automatecli.usage_reservations WHERE job_id=job FOR UPDATE;
  IF NOT FOUND OR budget.closed OR (ceiling>0 AND budget.settled_microunits+budget.pending_microunits+ceiling>budget.limit_microunits) THEN
    RAISE EXCEPTION USING ERRCODE='BG001',MESSAGE='Job budget unavailable';
  END IF;
  IF (SELECT count(*) FROM automatecli.usage_operations WHERE job_id=job)>=10000 THEN
    RAISE EXCEPTION USING ERRCODE='BG001',MESSAGE='Job metering operation limit reached';
  END IF;
  IF task.deadline_at<=clock_timestamp() OR claim.expires_at<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='BG002',MESSAGE='Usage lease expired'; END IF;
  INSERT INTO automatecli.usage_operations(id,tenant_id,workspace_id,job_id,attempt_id,lease_id,fence,kind,source_id,payer,max_microunits)
    VALUES(op,task.tenant_id,task.workspace_id,job,attempt,lease,fence_value,operation_kind,source,funding,ceiling);
  IF ceiling>0 THEN UPDATE automatecli.usage_reservations SET pending_microunits=pending_microunits+ceiling WHERE job_id=job; END IF;
  RETURN true;
END $$;

CREATE FUNCTION automatecli.settle_usage_operation(op uuid,job uuid,settlement text,digest text,cost bigint,input_count bigint,output_count bigint,elapsed bigint,bytes bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE previous automatecli.usage_operations%ROWTYPE;
BEGIN
  -- Job lock order matches begin and the terminal job trigger. Settlement is
  -- historical accounting and deliberately accepts receipts after lease expiry.
  PERFORM 1 FROM automatecli.jobs WHERE id=job FOR UPDATE;
  SELECT * INTO previous FROM automatecli.usage_operations WHERE id=op AND job_id=job FOR UPDATE;
  IF NOT FOUND OR settlement IS NULL OR settlement NOT IN ('reported','confirmed_no_charge') THEN
    RAISE EXCEPTION USING ERRCODE='BG002',MESSAGE='Usage settlement denied';
  END IF;
  IF previous.outcome<>'unknown' THEN
    IF ROW(previous.outcome,previous.receipt_digest,previous.platform_microunits,previous.input_tokens,previous.output_tokens,previous.compute_ms,previous.storage_bytes)
      IS DISTINCT FROM ROW(settlement,digest,cost,input_count,output_count,elapsed,bytes) THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Usage operation already settled with different evidence';
    END IF;
    RETURN false;
  END IF;
  IF cost>previous.max_microunits THEN
    -- Preserve actual spend and stop new paid work when a provider exceeds its bound.
    UPDATE automatecli.usage_budget_settings SET paid_enabled=false,admission_sequence=admission_sequence+1 WHERE id=1;
  END IF;
  UPDATE automatecli.usage_operations SET outcome=settlement,receipt_digest=digest,settled_at=clock_timestamp(),platform_microunits=cost,
    input_tokens=input_count,output_tokens=output_count,compute_ms=elapsed,storage_bytes=bytes WHERE id=op;
  IF previous.max_microunits>0 THEN
    UPDATE automatecli.usage_reservations SET pending_microunits=pending_microunits-previous.max_microunits,settled_microunits=settled_microunits+cost WHERE job_id=job;
  END IF;
  RETURN true;
END $$;

ALTER FUNCTION automatecli.track_job_usage_reservation() OWNER TO automatecli_control;
ALTER FUNCTION automatecli.begin_usage_operation(uuid,uuid,uuid,uuid,bigint,text,text,text,bigint) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.settle_usage_operation(uuid,uuid,text,text,bigint,bigint,bigint,bigint,bigint) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.track_job_usage_reservation(),automatecli.begin_usage_operation(uuid,uuid,uuid,uuid,bigint,text,text,text,bigint),automatecli.settle_usage_operation(uuid,uuid,text,text,bigint,bigint,bigint,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.begin_usage_operation(uuid,uuid,uuid,uuid,bigint,text,text,text,bigint),automatecli.settle_usage_operation(uuid,uuid,text,text,bigint,bigint,bigint,bigint,bigint) TO automatecli_meter;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
