DROP INDEX "radcore"."ux_month_locks_month";--> statement-breakpoint
ALTER TABLE "radcore"."month_locks" ADD COLUMN "employee_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."month_locks" ADD CONSTRAINT "month_locks_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_month_locks_employee" ON "radcore"."month_locks" USING btree ("employee_id","month") WHERE "radcore"."month_locks"."employee_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_month_locks_month" ON "radcore"."month_locks" USING btree ("month") WHERE "radcore"."month_locks"."employee_id" is null;--> statement-breakpoint
-- The month lock gained a column: re-attach its audit with it kept (RAD-219).
SELECT radcore.audit_attach('month_locks', keep => array['month', 'closed', 'employee_id']);
