BEGIN;
CREATE TABLE public.toolbox_stats_v1 (
  stage text NOT NULL CHECK (stage IN ('prod','preview')),
  k text COLLATE "C" NOT NULL CHECK (length(k) BETWEEN 1 AND 240),
  v jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stage, k)
);
ALTER TABLE public.toolbox_stats_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.toolbox_stats_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.toolbox_stats_v1 TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
