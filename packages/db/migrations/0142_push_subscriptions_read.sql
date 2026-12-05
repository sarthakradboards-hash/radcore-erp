-- RAD-182 (auditor-4): the read login cannot read a device address or key (together they let anyone send to it), as for secrets.
REVOKE SELECT ON "radcore"."push_subscriptions" FROM radcore_read;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "created_at", "created_by", "updated_at", "updated_by") ON "radcore"."push_subscriptions" TO radcore_read;
