ALTER TABLE teachers ADD COLUMN puntaje_evaluacion numeric(10,4);
ALTER TABLE teachers ADD CONSTRAINT teachers_puntaje_evaluacion_check
 CHECK (puntaje_evaluacion IS NULL OR
   (puntaje_evaluacion >= 0 AND puntaje_evaluacion < 'Infinity'::numeric));
