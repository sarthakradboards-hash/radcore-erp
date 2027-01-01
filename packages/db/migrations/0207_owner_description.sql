-- The owner changes everyone's role now (RAD-278 D-004, D-096), so the old "manages no users" goes. An admin's own wording stays.
UPDATE radcore.roles SET description = 'The founder: every dashboard, reads every section, approves and changes anyone’s role; creates no day-to-day documents'
WHERE key = 'owner' AND description = 'The founder: every dashboard, reads every section, approves; creates no day-to-day documents and manages no users';
