# Questions for the chartered accountant

As at 2 January 2027. Every question below is still open: the documents record no answer from the CA yet.

**How to answer.** For each line: the rule and where it comes from, or "it depends on X", or "I need Y first". If a
line reads the law wrongly, say so: RadCore follows your answer, not ours. Until then it does what the last column
says. Figures in the examples are made up.

Numbers CA-01 to CA-52 are those of the [full question list](source/10-Questions-for-CA-and-Counsel.md), which has the
background to each. CA-53 to CA-55 are new here.

## 1. Answer these first: work is stopped, or real data can't go in

| No. | Question | What waits on the answer |
|---|---|---|
| CA-15 | For goods we import: which costs become part of a vehicle's cost (freight, insurance, customs duty, agent, port)? | Adding these costs to each vehicle. Today a shipment only shows how they would be shared: freight by weight, the rest by value. |
| CA-15 | How is the customs value worked out, and is import GST claimed in the month of the bill of entry or the month it shows in GSTR-2B? | Recording the bill of entry, and the import line of GSTR-3B. |
| CA-15 | Do we owe GST ourselves on sea freight when the supplier's price already includes freight? Does any cess apply to what we import? | The same bill of entry work. |
| CA-16 | Can we claim the GST that the customs agent, port and transporter charge, so that only the amount before GST goes into the goods' cost? | The same cost sharing. |
| CA-32 | Which day's exchange rate values a foreign supplier's bill: the bill's date, the bill of entry's, or another? | Entering a foreign supplier's bill. Today it is refused. |
| CA-32 | We owe 1,000 dollars booked at 80 and pay at 82. Is the 2,000 rupees a gain or loss for the year, or part of the goods' cost? What if we paid in advance, and what do we do with amounts still owed on 31 March? | Paying a foreign supplier. |
| CA-53 | When we pay a supplier abroad, for goods or for services such as online ads, must we deduct tax, and which forms go with the payment? | Paying a foreign supplier. Today no tax is deducted on a service from abroad. |
| CA-25 | May each vehicle be valued at its own purchase cost, and spares at a moving average for each place? For example, two vehicles bought at 60,000 and 45,000 stay at those figures. | Loading the real opening stock. RadCore already works this way. |
| CA-27 | On the day we switch over, what cost does each vehicle and each spare open at, given the way Vyapar values stock? | Loading the real opening stock. |
| CA-26 | Should we switch on 1 April or during the year? If during the year, how do we carry the profit, TDS and salary totals so far? | The switch-over date and every opening balance. |
| CA-28 | Is it enough to bring in old unpaid invoices one by one with a summary line for each GST rate, so credit notes can still refer to them? | The same opening balances. |
| CA-54 | An agent earns commission on the vehicles they bring us. May we book each agent's month as a supplier's bill? In which month does it count: the sale's, or the bill's? | Booking and paying commission. Today RadCore works it out and books nothing. |
| CA-54 | What tax do we deduct from that commission, and above what amount? What document do we need from an agent with no GST number? | The same. |
| CA-09 | A vehicle leaves at closing time and its invoice is made the next working day. Is that allowed, and how many days late may an invoice be? | The allowed delay, now 0 days: staff must invoice the same day, or the Owner dates the invoice back. |
| CA-31 | We sell stock to a franchise that has its own GST number. Is an ordinary tax invoice the right document, and what do we do with our stock already lying in franchise stores? | Clearing stock already in franchise stores. New stock is sold to them on an invoice. |

## 2. Before the first real GST return

| No. | Question | What waits on the answer |
|---|---|---|
| CA-01 | What was our turnover each year since 2017-18, and does it mean we must issue e-invoices? | The link to the e-invoice portal. Today the number is typed in by hand. |
| CA-36 | If an invoice needed an e-invoice number and has none, what happens to us and the buyer, and how long do we have to put it right? | How firmly RadCore stops such an invoice. |
| CA-45 | How many decimals may an e-invoice show in a unit price? | The same link. RadCore keeps 6. |
| CA-02 | When do we need an e-way bill: when a customer rides the vehicle away, and for deliveries inside our state? Above what value? | E-way bills. Not built. |
| CA-03 | Do we file GST monthly, or quarterly with monthly payment? | Quarterly filing. RadCore files monthly. |
| CA-04 | Is it right that we claim no GST on bills from suppliers who are unregistered or on the composition scheme? Which purchases from them make us pay the GST ourselves? | A setting. RadCore claims only from regular suppliers. |
| CA-05 | On which costs is GST credit blocked: demo vehicles, free samples, free warranty parts, staff vehicles, food, travel? | Each expense type's rule. A new type starts as blocked. |
| CA-06 | For online ads and other services from abroad, transport agencies, lawyers and sponsorship: at what rate do we pay the GST ourselves, and when can we claim it back? | The rows of that table, now marked unconfirmed. Credit is used from the next return. |
| CA-07 | Do we make any tax-free, export or SEZ sales, or sell through Amazon or Flipkart? | Those parts of the GST return. Exports and marketplace sales aren't built. |
| CA-08 | A GST-registered buyer from another state collects goods from our counter. Is that a sale within our state or between states? | The tax split on such sales. RadCore uses the shop's state for a counter sale. |
| CA-08 | When goods go to a different address from the buyer's, whose state decides? And for repairs and labour? | The tax split. RadCore uses the delivery address. |
| CA-09 | Is no GST due on an advance for a vehicle, while an advance for a service owes GST when received? Which receipt must we give? | Taking advances for services, which RadCore refuses until you answer. |
| CA-10 | Until what date can a credit note reduce our GST, how do we book a later one, and do we ever need to send customers debit notes? | Debit notes to customers. RadCore bears the tax on a late credit note as our own cost. |
| CA-11 | We find a wrong GST number or value after filing. Do we amend the invoice, or credit it and make a new one? | Wider amendments. RadCore amends only the GST number, within the same state. |
| CA-12 | Which credit checks must the software make: the last date to claim, matching with GSTR-2B, unpaid bills after 180 days, sharing for tax-free sales? | The checks you want built. RadCore enforces only the last date. The rest is your monthly check. |
| CA-13 | Please check where we put each figure in GSTR-3B, box by box. | The first real filing. |
| CA-14 | In what order is credit used against the tax we owe, and which accounts take interest, late fees and opening credit? | The first real filing. RadCore's order is in ADR-010, section 7. |
| CA-17 | Must our invoices show 4 or 6 digits of the HSN code, and may the description be blank in the return? | A setting, now 6 digits. |
| CA-34 | Please confirm the GST rate of every item since 22 September 2025, including scooters, batteries, chargers and spares. | Loading the new rates. A draft is ready and held for you. |
| CA-35 | Does our printed invoice show everything the rules ask for? | The final invoice layout. |
| CA-43 | For a buyer with no GST number, is the 50,000 limit for writing their name and address before or after tax? | A setting, now after tax. |
| CA-44 | Which characters, and how many, may an invoice number have? | The final number format, before the first real invoice. |
| CA-55 | Above what invoice value must a sale to an unregistered buyer in another state be listed one by one in GSTR-1? | A setting, now 1,00,000. |
| CA-33 | May we round an invoice to the rupee with a round-off line, and how is the tax itself rounded in the return? | Nothing stops. RadCore rounds the total. |
| CA-50 | Does anything we sell attract cess? | Cess rates. RadCore charges none. |
| CA-52 | When we send goods back to a supplier, do we give up the GST credit then, or when their credit note arrives? | The month it counts. RadCore does it when the goods go back. |
| CA-30 | What must we report for goods sent to a job worker, and must those challans be listed in GSTR-1? | The job work report. Not built. |
| CA-51 | If goods don't come back from a job worker within a year, what tax is due, from which date and on which document? | The booking for it. RadCore only flags them. |

## 3. Before the first real TDS, and for cash and the accounts

| No. | Question | What waits on the answer |
|---|---|---|
| CA-18 | What are the TDS rates and limits this year for contractors, professional fees, rent, commission, interest and purchase of goods? | The rate table, now marked unconfirmed. Purchase of goods isn't in it. |
| CA-19 | Is TDS deducted when the bill is booked or when it is paid, whichever comes first? Is it worked out before GST? | RadCore says yes to both. |
| CA-20 | What rate applies when the supplier has no PAN, or a PAN that isn't active? | The no-PAN rate. |
| CA-21 | Is TDS rounded to the nearest rupee? | RadCore says yes. |
| CA-22 | What are the dates, forms, interest and late fees for TDS, and how do we correct tax already deposited? | Correcting a deposited deduction, which RadCore refuses, and the TDS return file. |
| CA-23 | Must we collect tax on any vehicle we sell? How do we book tax that a marketplace collects from us? | Marketplace sales. Not built. |
| CA-24 | What are the daily cash limits for receiving from a customer and paying a supplier? | Two settings. |
| CA-49 | Does a cash refund to a customer count towards the daily limit on cash payments? | RadCore counts it. |
| CA-48 | A customer held back TDS when paying. Can we refund the full amount, or only the cash we received? | RadCore allows the full amount. |
| CA-47 | A customer cancels a booking and we keep the advance. Is GST due on it, and on which document? | Keeping an advance. RadCore can only refund it or hold it as the customer's credit. |
| CA-25 | What must be booked before we close a year (depreciation, provisions, interest, income tax)? | The year-end checklist. |
| CA-29 | Is a free part fitted under warranty a sale for GST, and does its credit stay? Is a demo vehicle stock or an asset? | How demo vehicles are booked. RadCore keeps them as stock. |
| CA-38 | How do we treat GST on bank charges, shipping, and what marketplaces deduct? | Marketplace payouts. No credit is claimed from a bank statement alone. |
| CA-39 | Can we claim the GST on cloud and software bills, from India and from abroad? | Nothing stops. |
| CA-46 | Do you want code numbers on our accounts, and in which scheme? | The codes. There are none today. |
| CA-37 | If we ever take a second GST number, who files what, and how are transfers between the two taxed? | RadCore runs one company and one GST number. |
| CA-40 | How many years must we keep books, GST, tax and salary records, and does that cover backups? | How long backups are kept. |
| CA-41 | Must our books and their backups stay in India by law? | Where backups may be stored. |
| CA-42 | If the internet is down at the counter, may we give a provisional bill and make the real invoice later? | Selling while offline. Not built. |

## 4. Salaries

The PF, ESIC, professional tax, salary tax, bonus and gratuity questions are LB-01 to LB-15 in the full list, for the
CA or a payroll adviser. The first real payroll waits on them: a month can't be approved on a rate nobody has confirmed.
