-- RAD-254: a draft made from an online order before 0194 holds no ship-to, so it would post on the billing state. It takes its
-- orders' (name, or the party's; address; state). A draft whose orders differ in address or state is left as it is: it posts
-- on the billing state if confirmed as it stands, and saving it again is refused (ship_to_differs). Posted invoices are not touched.
-- A draft already approved under an override changes its place of supply here, so it is approved again.
UPDATE radcore.invoices i SET ship_to_name = coalesce(o.name, p.name), ship_to_address = coalesce(o.address, ''), ship_to_state_code = o.state_code
  FROM (SELECT l.invoice_id, min(so.ship_to_name) AS name, min(so.ship_to_address) AS address, min(so.ship_to_state_code) AS state_code
          FROM radcore.invoice_lines l
          JOIN radcore.delivery_lines dl ON dl.id = l.delivery_line_id
          JOIN radcore.deliveries d ON d.id = dl.delivery_id
          JOIN radcore.sales_orders so ON so.id = d.order_id
         GROUP BY l.invoice_id
        HAVING count(DISTINCT (coalesce(so.ship_to_address, ''), coalesce(so.ship_to_state_code, ''))) = 1) o, radcore.parties p
 WHERE o.invoice_id = i.id AND p.id = i.party_id AND i.status = 'draft' AND i.ship_to_state_code IS NULL AND o.state_code IS NOT NULL;
