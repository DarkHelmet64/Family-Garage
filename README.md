# Family Garage

A vehicle log for a family's cars: fill up the tank, type in the pump reading,
and the site works out your MPG. It also keeps track of service — what's due
when, what's overdue, and what you've already had done and paid for.

No build step, no framework — plain HTML/CSS/JS, hosted for free on GitHub
Pages, data stored for free in Firebase Firestore. It updates live on every
device, so a fill-up logged at the pump is on the kitchen iPad before you're
home.

Built phone-first, and past **768px wide it opens up for a tablet**: the
reading column widens, and the three screens that are really a flat set of
interchangeable cards — the garage's own vehicles, its look-ahead grouped by
vehicle, and the parts shelf — grid two across instead of stretching one card
to fill the space. Everything else (a vehicle's own page, forms, the schedule,
the gas log) stays the single column it always was, just with more room around
it — those already read top to bottom rather than as a set of peers, and
forcing them into a grid would fight that. A form still opens as the same
centered dialog it always has; it was never meant to fill the width.

## How it works

- **Garage** (the site's root URL) is home base. **🔧 + Service** and **⛽ +
  Fill-up** at the top ask which vehicle, then open the sheet for it. Below:
  every vehicle with its average MPG and odometer, **🔩 Inventory** (the parts
  shelf), **Planned & scheduled** — every service not yet done across the
  garage, with **Schedule** and **Mark done** — and **Coming up**, what's
  overdue and due soon, where a due job's **Plan** button plans it with its
  usual parts. See [What's coming up](#whats-coming-up).
- Every action sits at the top of what it acts on rather than under it: a
  page's own action beside its heading (**More** on the garage, **+ Add a
  service** on the schedule, **+ Add a part** on the shelf), and a section's on
  its section heading (**Show all** on the gas log). A list growing longer never pushes its own control further down the
  page.
- **Vehicle page** (`?vehicle=<id>`) is that vehicle's history: average MPG up
  top with a chart of your recent fill-ups, **⛽ Log fill-up**, the numbers that
  come out of the log (best, worst, cost per mile, average price per gallon,
  total spent on fuel), what's planned and scheduled for it, its service
  history, then the gas log itself. Services are started from the Garage.
- **Add a vehicle** (`?new`): a name is all that's required; year/make/model
  and a starting odometer are optional.
- Tapping any row in the gas log or the service list opens it for editing, and
  that sheet is also where you delete it.
- Already keeping this in a spreadsheet? **More > Import from a spreadsheet**
  reads an `.xlsx` or `.csv` — fill-ups or service records — and works out the
  columns for itself. See [Importing from a spreadsheet](#importing-from-a-spreadsheet).

One shared login covers the whole family. See
[The family login](#the-family-login).

## One-time setup

### 1. Create a free Firebase project

1. Go to <https://console.firebase.google.com/> and create a new project
   (the free "Spark" plan is all you need).
2. In the project, click the **Web** icon (`</>`) to register a new web app.
   You don't need Firebase Hosting for this — just registering the app.
3. Firebase will show you a code snippet with an `import ... from "firebase/app"`
   line and a `const firebaseConfig = { ... }` object. **Only copy the values
   inside `firebaseConfig`** (apiKey, authDomain, projectId, etc.) — ignore
   the `import` line and the `initializeApp(...)` call, those are for a
   different (bundler-based) project setup and will break this site if pasted
   in as-is.
4. Open `firebase-config.js` in this repo and replace the `YOUR_...`
   placeholders inside `export const firebaseConfig = { ... }` with the ones you
   copied. Leave the `export const firebaseConfig = {` line and the file
   structure as they are.

### 2. Turn on Firestore

1. In the Firebase console, go to **Build > Firestore Database** and click
   **Create database** (choose any nearby region, "production mode" is fine).
2. Go to the **Rules** tab and replace the default rules with the contents of
   [`firestore.rules`](./firestore.rules) from this repo, then **Publish**.

These rules let in only the family login, so nothing loads until you've set
that up: see [The family login](#the-family-login).

### 3. Host it for free on GitHub Pages

1. In this repository on GitHub, go to **Settings > Pages**.
2. Under "Build and deployment", set **Source** to "Deploy from a branch",
   pick `main` and folder `/ (root)`.
3. Save. GitHub will give you a URL like
   `https://darkhelmet64.github.io/Family-Garage/` — that's your app. The
   first deploy takes a minute or two.

### 4. Add your vehicles

Open the URL, tap **More > + Add a vehicle**, and fill in a name. Do that for
each car. **More > Show QR code** gives you a QR code for the site — print it
and stick it in the glovebox, so logging a fill-up at the pump is one scan
instead of hunting for a link.

## The gas log

Tap **⛽ Log fill-up** every time you buy gas and enter:

- **Odometer** — the reading on the dash when you pulled in.
- **Gallons** and **total cost** — straight off the pump or the receipt.
- **Date** and **station** (optional).
- **Filled the tank all the way** — leave this checked if you filled it up.

### How MPG is worked out

MPG is measured **between full tanks**. When you fill the tank all the way, you
know exactly how much fuel the last stretch of driving used: it's however much
it took to fill it back up. So each full-tank fill-up gets:

> miles since the last full tank ÷ gallons put in since then

A few things follow from that, and they're all deliberate:

- **Your first fill-up has no MPG.** There's no full tank before it to measure
  from. The second one is your first real number.
- **Partial fills don't get their own MPG** — you don't know how empty the tank
  was. Uncheck "filled the tank all the way" and those gallons simply roll into
  the next full tank, which keeps the numbers honest if you top off.
- **The average is weighted by gallons**, not an average of the per-fill-up
  numbers. A 400-mile road trip counts for more than a 30-mile errand, which is
  what you'd want.
- **Order comes from the odometer, not the date you typed it in.** A receipt you
  find in the glovebox a month later slots into the right place in the sequence.

If you enter an odometer reading lower than the highest one on record, the app
stops and asks — that's almost always a typo, and a bad reading throws off every
MPG figure after it.

**Cost per mile** and **average price per gallon** come out of the same log, so
they show up on their own once you've logged a couple of tanks.

### Readings that get left out

A gas log collects two kinds of strange number, and only one of them is worth
ignoring:

- **Bad data.** Usually a fill-up that never got logged — the next tank then
  gets credited with two tanks' worth of miles and reports roughly **double**
  the real MPG. A mistyped odometer misses by more still.
- **Real driving.** Towing a trailer, a winter of school runs, a mountain trip.
  Genuinely unusual, genuinely yours, and it belongs in your numbers.

So a reading is set aside when it's **at least double this vehicle's usual** —
double, triple, quadruple, or more. That's the shape of a missed fill-up, and
it's out of reach of any real driving, which rarely moves fuel economy by more
than a third. A tank at 21 MPG in a van that normally does 30 stays in and
becomes your honest "worst"; a tank at 60 does not.

"Usual" is measured from the calmer half of your log, not from all of it. Taken
across every reading, the yardstick would be inflated by the very numbers it's
meant to catch — with five ordinary tanks and one missed fill-up, the missed
one *is* the top of the range. It takes five readings before any of this
applies; below that there's nothing to compare against. Separately, anything
under 5 MPG is treated as a typo whatever the rest of the log says, since no
car has ever done that.

**Nothing is hidden or deleted.** A reading that isn't counted still sits in the
gas log with its MPG struck through and a note saying why, and still appears on
the chart in grey. It's left out of the average, best, worst, and cost per mile
— the figures a bad number would distort — while **total fuel spent and total
gallons still count every drop**, because that's money you actually spent.

**You have the final say.** Tap any fill-up and there's a *Count this toward
your averages* tick box: turn a set-aside reading back on, or drop one the app
was happy with. Your choice sticks, and readings you've ruled on personally are
kept out of working out what "usual" means, so one deliberate oddity can't move
the bar for everything else.

## Importing from a spreadsheet

If you've been keeping this in Excel, Numbers, or Google Sheets, you don't have
to retype it. Open a vehicle, tap **More > Import from a spreadsheet**, choose
**⛽ Fill-ups** or **🔧 Service records**, and pick an `.xlsx` or a `.csv`.

Nothing is written until you've seen what it made of the file. The sheet that
comes up shows how many records it found, the first few exactly as they'll be
saved, and every row it's leaving out with the reason why — then the columns it
matched, in case any of them need pointing somewhere else.

It works out the layout for you:

- **Column names don't have to match anything.** For a gas log: Date, Fill Date,
  Odometer, Odo Reading, Mileage, Gallons, Litres, Total, Amount, Price/Gal,
  Partial?, Station. For service: Service, Work Done, Maintenance, Date
  Serviced, Completed, Odo, Cost, Amount, Shop, Garage, Performed By, Notes,
  Next Due, Due At. All recognised, in any order. Anything it gets wrong you can
  change with the dropdowns, and the preview updates as you do.
- **The header doesn't have to be row 1.** Title rows and blank lines above it
  are fine, and a workbook with several tabs opens on the one that actually
  looks like a fuel log.
- **Dates in any of the usual shapes** — real Excel dates, `2026-03-14`,
  `3/14/2026`, `14/03/2026`, `March 14, 2026`. If the column is
  day-first, one unambiguous row (anything above the 12th in front) sets the
  whole column that way.
Rows it can't use (a totals line at the bottom, a fill-up with no odometer
reading) are listed by their real row number in the spreadsheet, so you can go
look at row 14 and see row 14.

**Importing the same file twice is safe.** A record already in the log is
recognised and skipped rather than added again, so you can re-import after
adding a few rows and only the new ones come across. Rows repeated *within* the
file are caught the same way, and reported separately so you can tell which is
which.

### Fill-ups

- **Litres are converted to gallons**, with the box already ticked if the
  column is named that way. Untick it if it's wrong; the gallons in the preview
  change straight away.
- **No total-cost column?** If the sheet records the pump price per gallon
  instead, the cost of each stop is worked out from that.
- **Full vs. partial tanks** come from a Full Tank or Partial column, whichever
  the sheet has. With neither, every row is treated as a full tank — that's what
  most logs record, and it's what MPG needs.
- A fill-up counts as one you already have when its **date and odometer** match.

Once the fill-ups land, MPG, cost per mile, and the rest are recalculated over
the whole history, imported and hand-entered alike.

### Service records

**Rows from the same trip become one visit.** A spreadsheet has to list three
jobs as three rows, but three jobs done on the same day at the same odometer
reading and the same shop were one trip — so they come in as one visit with a
line each, and the total added up, exactly as if you'd entered them by hand:

> rows 2–4 → **Oil change + 2 more** · Feb 4, 2026 · 50,120 mi · Dave's Auto ·
> **$412.35**

Same day but a different shop stays a separate visit, and a "next due" row is
its own reminder however many share its date. Untick **Combine rows from the
same visit** in the import sheet to keep every row separate instead; the preview
updates as you do, and shows which rows each visit came from.

Re-importing stays safe: every job inside a saved visit is matched
individually, so a sheet whose rows were merged is recognised row by row the
second time rather than coming back in as duplicates.

A service sheet is usually history — what was done, when, and what it cost — but
plenty of them carry a "next due" column as well, so both come across in one go:

- A row with a **date done or an odometer reading** becomes **history**, with
  its cost, shop, and notes.
- A row with **only a next-due date or mileage** becomes a **scheduled job**,
  and turns up in the Service list like one you'd entered by hand.
- A row with a name but no date, mileage, or due date can't be placed, so it's
  left out and listed.

Two records count as the same one when the **service name, date, and odometer**
all match — so two oil changes a year apart both come across, but importing the
same sheet twice doesn't double them.

Repeat intervals aren't set by an import, even if the sheet has a column for
them. A history of twelve oil changes would otherwise schedule twelve identical
reminders. Set the interval once, on the next service you log or mark done, and
it carries forward from there.

### If the file won't open

- **`.xls`** (the pre-2007 binary format) isn't readable here — open it and use
  **File > Save As** to make an `.xlsx`, then import that.
- Anything else that won't parse: export the sheet as **CSV** and import that
  instead. It goes through a completely separate reader, and every feature above
  works the same way.

## Service

On the Garage screen, tap **🔧 + Service**, pick the vehicle, then one of:

- **Plan or schedule a service** — puts one or more jobs on the list at
  once, as **Planned** (parts stay on the shelf) or **Scheduled** (it has a
  date, and its parts come out of the inventory) — see [Parts and
  supplies](#parts-and-supplies) for the three stages. **+ Add another job** for a second, third, and so on — each just a
  name ("Oil change", "Replace serpentine belt"). They share a due date, a
  due mileage, both, or neither (whichever's set is what the reminder goes
  by — leave both blank for a job you just want on the list, with nothing
  to remind you of yet), and optionally a shop and a note. Several jobs due at the same visit save
  as separate records, one per name, so each shows and gets marked done on
  its own. With more than one job listed, each part row asks which job it's
  for, and goes on that job's record (one left unpicked goes on the first).
  Logging those jobs later as one visit keeps each part on its own job, and a
  part's history names the job it went on. Visits saved before parts
  recorded their job can be filled in from **More → Fill in which job parts
  went on** on the garage screen: it matches a part to a job only where that
  job's usual parts or your other finished visits point to exactly one, says
  what it found before changing anything, lists what it couldn't settle for
  you to pick by hand (open the visit, choose under **Parts used**), and never
  moves a count. Nothing about it has
  to come from the [service schedule](#the-service-schedule) — the schedule
  is for jobs that come round on an interval; this is for the one-off — the
  belt that started squealing, the recall letter, the thing you noticed on
  the drive home. Either way it lands on the same list and appears in
  [What's coming up](#whats-coming-up) as **booked**.
- **Log a service already done** — one trip to the shop, however many jobs it
  covered.

### The description dropdown

The description box on a service record — and the "what was done" box on each
line of a multi-job visit — offers names from [Service
names](#service-names), narrowing as you type. Tap the box with it empty and
you get the list: favorites first, then everything else alphabetically, then
a handful of common ones (oil change, tire rotation, inspection…) if nothing
you've saved covers them yet.

A name scoped to particular vehicles only offers itself on those — see
[Which vehicles a part fits](#which-vehicles-a-part-fits) for the same idea
applied to parts. Everything else offers itself everywhere.

**The shop box is separate** — it isn't a saved list like service names, just
whatever you've typed into a shop field before, most recent first, drawn from
everywhere you've had work done across all your vehicles, not just this one,
since a family tends to use the same garage for both cars.

Arrow keys move through the list, Enter takes the highlighted one, Escape puts
it away — and Enter on a highlighted suggestion picks it rather than saving the
record. The list never covers the sheet's own Save and Cancel buttons.

### One visit, several jobs

A trip to the shop usually isn't one thing. The date, odometer, shop, labor
cost, and receipt are shared, so you enter those once and add a line for each
job: what was done, what it cost, and any note about that particular job.
**+ Add item**
adds another line, and the **total is added up for you** as you type — no adding
up the receipt by hand, and no invented number to reconcile against it later.

In the history a single-job visit reads exactly as it always has: the job's
name, then when and where. A visit covering several is headed by when and where
instead — with the jobs listed underneath, repeating the first one as a heading
adds nothing — and shows the total on the right:

> **Aug 27, 2026 · 50,120 mi · Dave's Auto** — **$412.35**
> · Oil change $79.95 · Air filter $42.40 · Brake pads $290.00

A visit is named after its first job. That name is what a follow-up scheduled by
a repeat interval carries, what shows in **Coming up**, and what the description
dropdown offers, so it stays a real service name rather than a summary.

Records entered before this, and ones brought in by the spreadsheet importer
(one row is one job), are read as a visit with a single line, so nothing needed
converting.

#### Turning the list into a visit

With more than one job waiting on a vehicle, **🔧 + Service** on the Garage
screen offers **Log planned jobs as one visit**, which opens that same sheet
with the work already typed in: a line per job in the order the list shows
them, each job's note beside it, the parts
those jobs said they'd need added up across all of them, and the shop if every
one of them names the same shop. Fill in what each cost and save, and you get
**one** record covering the lot.

The jobs that were still on the sheet when you saved come off the service list —
the visit is now what says they were done. **Take a line off** and its job stays
where it was: that's how you say you didn't get to that one after all. The
schedule picks all of this up on its own, since a job done inside a multi-item
visit counts as done, so their next-due dates move forward without you touching
the schedule page.

Renaming a line rather than removing it leaves its job on the list too — matching
is by name, and the app would rather leave something behind than delete the wrong
thing.

#### Combining past visits

Sometimes two records really were one trip — an oil change and a tire rotation
logged as separate visits when they happened at the same shop on the same day.
**Combine**, on the Service history heading, turns any picked pair (or more)
into a single record. It only appears once you've tapped **Show** — nothing to
pick from with the list still collapsed.

Tap **Combine**, check the ones that belong together, and tap the button that
appears once you've picked at least two. The sheet opens with everything already
in it — a line per job, their costs, their parts, their receipt photos — as if
you'd logged them together in the first place. The date and odometer default to
the **earliest** of the visits you picked, on the theory that's the one the
others actually happened alongside; change either if that's not right.

Save, and the records you picked collapse into the one you're looking at — the
others are deleted, their parts and photos already moved across, nothing taken
off the shelf a second time for parts that were already booked out when each
visit was first logged. Unlike folding open jobs into a visit, there's no
partial-match safety valve here: picking the records is already the deliberate
step, so editing a line before you save changes what it says, not whether its
source record gets combined in.

#### Labor cost

**Labor cost (optional)** sits next to Shop whenever you're logging or marking
a service done — a plain log, **Mark done**, **Log as one visit**, **Combine**,
or editing an already-done record. It's a whole-visit figure, not one more line
item — set once for the trip, the way Shop is, rather than split across jobs
that don't actually bill separately for the work. It's added on top of
whatever the items list comes to, folded straight into the same running
**Total** shown as you fill the sheet in — so what you see there while
entering it already matches what's about to be saved, not just the items
above it. Once saved it shows on its own line ("Labor $60.00") alongside the
items wherever a visit's breakdown is shown, so the total on the right always
matches what's itemized underneath it. **Service total**, **Total w/
service**, and **Cost per mile w/ service** on the vehicle page all count it —
labor is part of what a visit actually cost, same as any job on it.

Folding several open jobs into one visit, or combining several past ones, adds
their labor costs together rather than picking one and dropping the rest —
nothing about the trip gets left behind, same as items and parts. It never
appears on the not-yet-done scheduling sheet (**Schedule something coming
up**) — there's no labor to speak of until the work's actually done.

Open services are sorted with the most pressing first and color-coded: red for
**overdue** (the date has passed, or you've driven past the mileage), amber for
**due soon** (within 30 days or 500 miles), plain for everything further out.
The garage card doesn't repeat any of that — **Coming up** already covers
overdue and due-soon work, so you're not told about the same job twice.

When you log a completed service you can also set **do it again in ___ miles**
or **___ months**. That schedules the next one right then — log an oil change at
49,240 miles with "again in 5,000 miles", and "Oil change, due at 54,240 mi"
appears on the list. **Mark done** on a scheduled service does the same thing:
it fills in today's date and your current odometer, and rolls the next one
forward if the service repeats.

Nothing here sends notifications — there's no server to send them. The app knows
what's due whenever you open it, which is what **Coming up** and the badges on
each vehicle's own service list are for.

### The service schedule

**🗓️ Service schedule**, above the Service section on a vehicle's page, is
where you say how often each job comes round on
*this* vehicle — every 5,000 miles, every 6 months, or both, whichever falls
first. Intervals belong to the vehicle because they differ: a van that tows
wants its oil changed sooner than a car doing the school run, and two vehicles
in the same driveway rarely share a service book.

Each row then answers the question the page exists for — when is this next
needed:

> **Oil change** — every 5,000 mi or every 6 months
> last done Aug 27, 2026 at 52,400 mi
> next: due Feb 27, 2027 (in 184 days) · due at 57,400 mi (5,000 mi away)

Overdue first, then due soon, then the rest. Nothing here is stored as a
reminder: the next-due figures are worked out from your history every time the
page opens, so **logging a service moves them on its own**. Shorten an interval
and every date recalculates on the spot.

**+ Add a service**'s own Service box offers **favorites only** — see
[Service names](#service-names). The schedule is meant to hold the handful of
jobs you actually keep on a recurring interval, not every name you've ever
typed, so nothing suggests itself here until you've starred it.

An entry can also say **what it needs off the shelf** — the same "Parts
needed" picker as everywhere else, set on the entry itself rather than typed in
fresh each time it comes round. This is only ever a default: set it once on
"Oil change" and every future **Plan** for that job carries it straight
onto the booked record — no prompt, no extra tap, nothing to remember when
you're standing at the shelf doing the work. The entry itself never touches
the shelf; it's the booked job's own copy, made the moment it's
planned, that sets the parts aside. See [Parts and
supplies](#parts-and-supplies) for what that means and when it happens.

### A job you've never logged

There's no last-done to count from, so the vehicle's own beginning stands in:
**zero miles, on January 1st of its model year**. A cabin filter due every 12
months, never logged, on a 2016 car was due in January 2017 — so that's what the
row says, and it reads as overdue, which it is.

> **Cabin air filter** — every 12 months
> never logged — counting from new, Jan 1, 2016 at 0 mi
> next: due Jan 1, 2017 (3,526 days ago)

The row says what it counted from, because a figure worked out from the
vehicle's age is an assumption and one measured from a service you logged isn't.
Log the job once and the assumption is gone — the real date takes over.

A vehicle with **no model year** has no such date to fall back on. Those entries
stay as they were: "not logged yet", with no next-due, until you log one.

These jobs are counted in [What's coming up](#whats-coming-up) too, where one
counted from the vehicle's age reads as **overdue** like any other — which, on a
2016 car, it is.

A job done as part of a multi-item visit counts — if your February trip covered
an oil change, an air filter and brake pads, all three have their own last-done
date and their own next-due.

This page only holds the rules. Each job says **Overdue**, **Due soon** or **Not
due yet**, or **Planned** or **Scheduled** once you've acted on it.

Doing one starts on the **Service** page, which lists every vehicle's jobs from
its schedule: overdue and due soon first, and the rest folded under **Not due
yet**. **Plan** works on any of them, however far off, and brings the job's
usual parts or shop with it. A job already planned isn't offered again. **Service
schedule** there opens a vehicle's schedule.

Once there's more than one job waiting on a vehicle, **🔧 + Service** on the
Garage screen offers **Log planned jobs as one visit** — see [One visit,
several jobs](#one-visit-several-jobs).

### Receipt photos

A completed service record can carry photos of the receipt. They're added in the
same sheet you log the work in — **+ Photo** under *Receipt photos* — so a
receipt can go on as the service is logged rather than after saving and
reopening it. The same sheet is where you'd add one later: tap the record, add
the photo, save.

Tap a thumbnail to see it full size, which is also where **Remove** is. A record
with receipts shows a 📎 and a count in the service list, and deleting the record
takes its photos with it.

**Pinch to zoom in on it, drag to pan around once you have, double-tap to jump
back out** — the usual gestures, scoped to just the photo itself, so pinching
the photo zooms the photo rather than the page; anywhere else, pinch-zoom
works on the page as normal. On a mouse: scroll to zoom, drag to pan,
double-click to toggle.

**Where they're stored.** Beside the record in Firestore, not in Cloud Storage.
Cloud Storage on a newly created Firebase project generally wants a billing
account attached, which this app is built to avoid — worth checking in your own
console if you'd rather have full-resolution originals. Keeping them in
Firestore means no bucket, no CORS setup, and no second set of rules.

The trade is a size ceiling: a Firestore document tops out at 1 MiB, so each
photo is resized and re-compressed in your browser until it's comfortably under
that. A 7 MB, 2400×3200 phone photo comes out around 200 KB at 1050×1400 —
plenty to read a receipt, and no loss that matters for black text on white
paper. Photos are rotated the right way up on the way in, since phones record
orientation separately from the pixels.

At roughly 200 KB each, Firestore's free 1 GiB holds a few thousand receipts.
The photos are only fetched when you open a record, so a long service history
stays quick to scroll.

## Notifications

**More > Notifications** turns them on for the phone, tablet or computer in your
hand, and picks which vehicles it hears about and what time. On an iPhone or iPad this only
works from the Home Screen app (Share > Add to Home Screen), on iOS 16.4 or
newer.

A device hears at most once a day, soon after the time it picked (7 AM unless
changed), and only when something is new since last time:

- a job becoming due soon, and again when it's overdue
- a scheduled job the day before, that morning, and once more if its day passes
  without being marked done
- a part reaching its low level
- a drop in gas mileage, or an unusually long gap since the last fill-up

The first one lists everything already waiting. **Not now** in Needs attention
quiets notifications too.

They're sent by a free job on GitHub, `.github/workflows/notify.yml`. Setting it
up takes two steps, once:

1. Publish the current `firestore.rules` (see below), so devices can be saved.
2. In the GitHub repository, **Settings > Secrets and variables > Actions > New
   repository secret**, named `VAPID_PRIVATE_KEY`. Its value is the private half
   of the key in `push-config.js`. To make a new pair, run
   `npx web-push generate-vapid-keys` and replace both halves.

The job runs twice an hour, but GitHub can start it late or skip it. If that's
not good enough, a timer outside GitHub, such as
[cron-job.org](https://cron-job.org), can start it instead:

- On GitHub, **Settings > Developer settings > Personal access tokens >
  Fine-grained tokens**, make a token for this repository only, with
  **Actions: Read and write** and nothing else. It can start this
  repository's jobs but not read its secrets or change its files. It goes
  in the timer and nowhere else.
- In the timer, every 5 minutes, send a **POST** to
  `https://api.github.com/repos/OWNER/REPO/actions/workflows/notify.yml/dispatches`
  with the headers `Authorization: Bearer YOUR-TOKEN` and
  `Accept: application/vnd.github+json`, and the body
  `{"ref":"main","inputs":{"test":"false"}}`.
  GitHub answers 204 (or 200 with the run's details) when it's right.
- When the token expires, make a new one and put it in the timer.

To test it, **Actions > Notifications > Run workflow** with **Send a test
notification** ticked. GitHub turns its own schedule off after 60 days without
a change to the repository, and emails you when it does; **Enable workflow** on
that same page turns it back on. An outside timer needs it on too.

## If something won't save

Almost every "nothing happens when I tap it" in an app like this is the database
refusing a read or a write, and the usual cause is `firestore.rules` in this repo
being newer than the rules published in your Firebase console. Firestore denies
anything a published rule doesn't explicitly allow, including whole
subcollections it has never heard of.

So: **when you pull changes that touch `firestore.rules`, paste the new file
into Firebase console > Firestore Database > Rules and Publish.** The app says
as much when it hits a refusal — the record still opens and still saves what it
can, and it names the fix rather than failing quietly.

## Parts and supplies

**🔩 Parts & supplies**, under the vehicles on the garage screen, is one shelf for the whole
household — a case of oil gets used on whichever car needs it, so parts aren't
owned by a vehicle. Each item has a name, and optionally a **brand**, a
**category**, a **part number**, a **model**, a **size**, who you **bought it
from**, what it costs each, and the level to keep it above.
Anything at or below that level is flagged as running low. Each row has
**Use** and **Bought**, and every change to the count is logged —
see [The stock log](#the-stock-log). Brands, categories and vendors you've already
typed are offered back as you type, so "Fram" doesn't become "fram" on the next
row.

It works like an actual cabinet, and a service moves through three stages
that the inventory follows:

1. **Planned** — a service you mean to do, with parts assigned. Nothing leaves
   the shelf; the inventory just shows them as planned: **3 cabin filters · 1
   planned · 2 free**.
2. **Scheduled** — it has a date and everything it needs, and its parts **come
   out of the inventory**. Scheduling needs a date, and it's refused if the
   shelf can't cover every part, naming what's short — buy it first, keep the
   service planned, or have the shop supply it.
3. **Done** — marked done, its parts are recorded as used. A scheduled job's
   parts are already out, so nothing moves again unless you used a different
   amount.

Moving a scheduled service back to planned, or deleting it, puts its parts
back. Each service also says where its parts come from: **My shelf**, or **The
shop supplies them** — a shop job's parts are on the record (what was fitted,
what it cost) but never touch your inventory, at any stage.

What's **free** is the inventory less what planned services mean to use, and
that's what the running-low flag and [the buy list](#whats-coming-up) go by,
so a service planned months out still prompts a restock in time.

The bold figure on each row is what's **in the inventory** — on the shelf, less
anything out for scheduled services. The lines under it explain the rest:
**5 planned · 3 qt free**, and **2 qt out for scheduled jobs**. A part nothing
is planned or scheduled for shows just the one figure.

Under each part's name is a line of its recent history — **Used on Blue
Odyssey, Oct 3 · Bought from NAPA, Sep 28** — from [the stock
log](#the-stock-log). The full story is in its history.

Give things categories and the shelf sorts itself into them, named categories
first and anything without one at the end. Categorise nothing and it stays the
one flat list it always was.

**+ Add a part** opens with **Start from an existing part (optional)** at the
top — pick one you've already got and everything but **On the shelf** loads
from it: brand, category, numbers, size, vendor, unit, conversion, cost, the
low-stock floor, notes, which vehicles it fits. Handy for a second batch of
something you're restocking, a bigger or smaller container of the same thing,
or just a near-identical item you'd rather tweak than type from nothing —
what you save is always a new, separate item on the shelf, never a change to
the one you copied. Leave it on **— start blank —**, the default, and the
sheet behaves exactly as it always has.

### Finding things on the shelf

Once there's anything on the shelf, a **Search the shelf** box sits above it.
It looks at everything a row shows — name, brand, category, part and model
numbers, size, vendor, notes — so "PH7317", "fram" and "filter" all find the
same oil filter. Give things more than one category and a chip per category
appears under it; tap one to show just that category, tap it again (or
**All**) to show everything.

### Keeping the shelf quick

The parts pages read only what they show, so they stay quick (and inside the
free Firebase allowance) as the history grows:

- What's set aside for jobs comes from **scheduled** jobs only, not every
  service ever logged. That takes one setting in your Firebase project — see
  below. Until it's there, the shelf reads every service instead, exactly as
  it used to, so nothing breaks; it's just slower with a long history.
- The history line on each row, and the **Purchases** page, read the last 90
  days of the log. **Show older purchases**, at the bottom of that page,
  brings in the rest.
- A part's own history reads that part's entries, not the whole log.

**The one-time Firebase setting.** In the Firebase console, open
**Firestore Database → Indexes → Single field**, choose **Add exemption**,
and enter collection ID `services` and field path `status`. Under
**Collection group** scope, turn on **Ascending**, then save. It takes a few
minutes to build. (Opening the Parts page before it exists also logs a
message in the browser console with a link that sets up the same thing.)

### Purchases

**Bought** on any shelf row logs a purchase — how many, what it cost
in total, who it was bought from, and the date, defaulting to today. Saving
adds that quantity onto the shelf and keeps a dated entry of the purchase
itself: what the part was called and counted in at the time, so a later
rename or removal doesn't change what the log says was bought. A brand-new
item's starting count is logged as a **starting count**, not a purchase —
what was already on hand may have been bought years ago, and the purchase log
is what's been spent.

**🧾 Purchases**, next to **+ Add a part**, lists every logged purchase,
newest first, with a running total of what's been spent. Tap one to correct
or delete it — the count moves to match. Only
purchases are listed here; using, recounting and jobs are in each part's own
history.

### The stock log

Every change to a part's count is logged with its date and what moved it, so
a count that's drifted can be traced instead of just overwritten:

- **Use**, on the shelf row, is for anything taken straight off the shelf
  without a service record — topping up washer fluid, a few rags. It asks how
  much (in the unit the part is used in), optionally which vehicle, and a note.
- **Recount what's on the shelf**, in a part's edit sheet, asks what's
  physically there right now (including anything set aside for scheduled
  jobs) and logs the difference. Editing a part no longer has an **On the
  shelf** box to type over; the count only moves through Use, purchases,
  recounts and jobs.
- Scheduling a service logs its parts going **Out for** it; moving it back to
  planned or deleting it logs them coming back. Finishing it logs **Used on**
  that job with the amount used. Changing what a finished job used logs the
  difference. Planning a service moves nothing, so it isn't logged.
- A Use, recount or starting count logged by mistake can be undone from the
  part's history (**Undo** on its row): the entry goes, and the count moves
  back by what it moved.

The parts picker on a service sheet shows what's **free** — anything already
set aside for other jobs is off that figure, so it can read lower than the
shelf page's bold number.

The log lives alongside purchases in Firestore, so the rules you've already
published cover it; nothing to republish.

**Moving from the old way of counting.** Until this version, booking a job
took its parts off the count straight away, so a part's count was what was
free rather than what was on the shelf. The first time the app opens after
updating, it moves each part over once: whatever booked jobs had taken goes
back on, so the count matches the shelf again, and the part is marked as
moved so it can never be added back twice (even with two phones open at
once). It needs a connection to do that; until it has one, jobs booked the
old way are still treated the old way, so nothing is ever taken off twice.

### A part's history

Tapping a part row still opens it for editing, exactly as it always has.
Inside that sheet, **View purchase & usage history** lists everything that's
moved its count, newest first, like a bank statement: what each purchase, use,
recount and job did, and how many that left. Purchases can be corrected there
(**Edit**), and anything else logged by hand can be undone. Jobs only planned
are listed apart, since they haven't taken anything yet.

It also says whether the history comes to the count:

- **This doesn't add up** — something is missing or wrong. The part is marked
  on the shelf too. Correct or add the entry at fault, or, if the history is
  right, use **Count what's there**: afterwards the two agree.
- **No starting amount** — the part was already on the shelf before anything
  was logged. Those are gathered in one button above the shelf, which records
  the difference as each one's starting amount without changing any count.

The whole shelf is checked once each time the app is opened, and only with a
signal, since a device's own copy may be missing records.

### Which vehicles a part fits

**Fits** is a row of chips, one per vehicle. Pick none — the default — and the
part counts as fitting anything, which is what a case of oil or a box of rags
is. Pick some and the shelf row says so.

The parts picker on a service sheet then offers only what fits the vehicle
you're logging against — the ones marked for it, plus everything marked for no
vehicle in particular. Mark nothing on the shelf as fitting that vehicle and the
picker says so rather than sitting there empty.

One exception, and it matters: a part **already on the record** stays offered
however it's marked. You can book a filter against the truck and mark it
van-only afterwards; dropping it from the list would empty the select and
quietly change what the record says was used.

### Using parts on a service

Every parts picker in the app — scheduling a job, editing one already booked,
or the completed-service sheet's **Parts used** — works the same way: pick an
item and how many. The option text shows what's **free**, with a warning under
any row asking for more than that. On a booked job the parts are set aside;
on a finished one they come off the shelf when you save.

Editing a finished job moves the shelf by the *difference*, not by the whole
amount again — change 5 quarts to 6 and one more quart comes off; change it
back down and that quart returns. Deleting a finished job puts its parts back;
deleting a booked one changes nothing on the shelf, since nothing had come
off. Quantities change by an atomic increment rather than by writing a number
worked out a moment earlier, so two phones logging service at once can't undo
each other's arithmetic.

Using more than you had leaves a negative count. That's kept rather than
quietly clamped — it means the count was wrong, and the row says so — and
**Recount** puts it right, with the correction logged.

### Counted, measured and reusable

Each item is one of three kinds, picked at the top of its sheet, and the
sheet only asks what that kind needs:

- **Counted** — filters, bulbs, wiper blades: whole items, counted in **each**
  (or box, set, pair…).
- **Measured** — oil, coolant, fluids: bought in a container and used by the
  amount. Say it **comes in** a jug, **measured in** qt, with **5** qt in one,
  and the shelf reads **2 jugs · 10 qt**. Buy it by the jug; **Use** it, or book
  it onto a job, by the quart — the shelf comes down by the right fraction of a
  jug (3 qt leaves **1.4 jugs · 7 qt**). Leave **measured in** blank to count it
  in the one unit it comes in.
- **Reusable** — a torque wrench, jack stands: never used up, so it has no
  count and is never "running low". **Use** logs where it was used, and
  logging a purchase records what it cost without counting it. It isn't
  offered in a job's parts picker, since there's nothing to take off the
  shelf.

A part saved before kinds existed keeps behaving exactly as it did: measured
if it was given a smaller unit to use it in, counted otherwise.

### What the parts cost, on the record

A service sheet works out what the parts you've booked cost, from each one's
**cost each** on the shelf, and puts each part's cost on **the job it went on**:

> **Parts used**
> 0W-20 oil (8 qt) × 5 — for ⌄ **Oil change** — *$8.99 each = $44.95*
> Oil filter (4 each) × 1 — for ⌄ **Oil change** — *$12.50 each = $12.50*
> Wiper blades (2 pair) × 1 — for ⌄ **Wiper blades** — *$18.00 each = $18.00*
> **Parts $75.45**

A trip to the shop is several jobs and the parts belong to particular ones — the
oil and the filter to the oil change, the blades to the wiper job — so each part
names its own. **One job on the sheet and there's nothing to ask**: everything
goes to it, and the picker doesn't appear. Move a part to a different job and
the money moves with it, off one line and onto the other.

A part with no cost recorded adds nothing, and with no priced parts at all the
cost is simply left blank — nothing is invented. Change the parts afterwards and
the lines follow, unless you've typed a figure over one yourself, in which case
that one stands: the receipt beats the shelf.

Which job each part went on is saved with the record, so reopening a visit puts
every part back against its own job.

### What the record keeps

A saved record says which part it was, not just how many:

> Used 5 × 0W-20 oil (M1-0W20, from NAPA), 1 × Oil filter

The name, unit, model, size and vendor are copied onto the record rather than
looked up from the shelf each time it's read. Edit a shelf entry, rename it, or
take it off the list entirely, and the record still says what was actually used
and where it came from. Parts with no model or vendor recorded read exactly as
they always did, and so do records written before any of this existed.

### Booking a job's parts ahead of time

The scheduled-service sheet has **Parts needed** too — the same picker, the
same behavior: pick what the job will take. Saved as **planned**, those parts
stay on the shelf; saved as **scheduled** (or with **Schedule** on its row),
they come out of the inventory. The job shows its stage and what it needs in
the service list, in amber if that part is running low once everything planned
is counted, and **Mark done** starts from that same list — adjusted for
whatever you actually used.

A [schedule entry](#the-service-schedule) — the recurring rule itself, not a
booked job — can carry its own **Parts needed** too, but that one's only ever
a default. It never touches the shelf on its own; it copies onto a job's own
list the moment **Plan** adds it. Change the parts on the entry
afterwards and it's the default for the *next* time that job comes round — a
job already booked keeps whatever it already set aside, unless you open that
job itself and change its own list.

## What's coming up

Under the vehicle list on the garage screen, **Coming up** is the whole garage's
attention list: everything **overdue** and everything **due soon**, and nothing
else. Work comfortably ahead is real, but it belongs on the vehicle's own page —
a garage screen that lists all of it buries the two jobs you actually have to
deal with.

It opens as a set of counts, by vehicle and by status:

> **BLUE ODYSSEY**
> ▸ Overdue **3**  ▸ Due soon **2**
>
> **RED TACOMA**
> ▸ Overdue **1**

**Tap a count** and it expands to the jobs behind it — a name and an **Open**
button each. Tap again to close it. Counts open independently, so you can have
one car's overdue list open beside another's, and the whole thing collapses back
to four lines.

Vehicles come in the same order as the cards above — by name, so the two lists
on this screen read down together and neither shuffles as the numbers change.

Everything else a job knows — its date, its mileage, what it needs off the
shelf, whether that date was measured or assumed — is one tap away behind
**Open**, on the page that owns it.

"Due soon" is the same 30 days or 500 miles the badges use everywhere else,
whichever falls first. To decide it, a job due on mileage is still turned into a
date using how fast that vehicle has actually been driven; only miles still to
drive can be dated that way, so a job you're already past is simply overdue.

It stays quick as your history grows. Each vehicle keeps a small summary — its
odometer, how far it's driven a day, and when each job was last done — updated
whenever you log a fill-up or a service, so Coming up reads only the jobs still
booked and the schedules, not every fill-up and finished service you've ever
logged. (The first visit after an update that changes what the summary holds
reads everything once, to refresh it.) The booked-jobs read uses the same
Firebase index setting as the [Parts page](#keeping-the-shelf-quick); without
it, Coming up still works, it just reads every service to find the booked ones.

Below the vehicle-by-vehicle list is **🛒 To buy** — a straight read of the shelf:
everything at or below the level you said to keep, whatever it took to get
there, with the count in the header. Each line says which one to buy and where:

> **0W-20 oil** — **2 qt short** · have 3, keep 5+
> *model M1-0W20 · 0W-20 · from NAPA*

With no level set for a part, only actually running out counts, and the line
says so rather than suggesting a figure nobody gave. A count gone negative —
more booked out than the shelf held — is a different kind of problem than
merely running low: the count itself is wrong, not just thin. That line reads
as short of zero rather than short of a level, turns red the same way [the
shelf page](#parts-and-supplies) already flags it for a recount, and sorts
to the top of the list ahead of everything else, however short that is.

**One chip per vendor** appears above the list once there's more than one on
it — tap one to narrow the list to just what that store carries, tap it again
(or tap **All**) to bring the rest back. The count in the header follows
whatever's actually showing, so it still reads as "how many, right now" once
you've narrowed it down rather than always quoting the grand total. A part with
no vendor set only shows under **All** — there's no store to file it under.
With everything from a single vendor, or nothing that names one at all, there's
nothing to filter and no chips appear.

**To buy** doesn't care what any job is due for, or when — a part set aside
for something eight months out counts exactly the same as one for tomorrow,
because it goes by [what's free](#parts-and-supplies): the shelf less
everything booked jobs have set aside. It shows whenever there's a shelf to speak of,
in one of two states: what's short, or "everything on the shelf is at or
above what you keep on hand" once nothing is. With no parts tracked on the
shelf at all, it doesn't appear — there's nothing yet to check.

Working out **Coming up**'s own job list needs every vehicle's schedule,
services and fill-ups, which the vehicle list itself doesn't — so both it and
**To buy** are read together, after the vehicle list has already been asked
for, and the list appears without waiting on either. Read once when the page
opens rather than watched live; coming back to the garage reads it again.

## Service names

The same job ends up typed a few different ways over the years — "Oil chg",
"oil change", "Oil Change" — and everything that matches on a job's name (the
schedule deciding what's already booked, the suggestion dropdowns, what shows
in **Coming up**) treats each spelling as a different job.

**More > 🏷️ Service names** is a register of every name in use across the whole
garage, with how many vehicles and how many records carry each — grouped the
same case-and-spacing-insensitive way scheduling already decides two jobs are
the same one, so "Oil chg" and "oil CHANGE" show up as one row, not two.

**+ Add name**, next to Merge, adds a name to the register directly — before
it's ever been typed into a record anywhere. It's there right away in the
suggestion dropdowns, ready to pick the first time it's actually needed.

Tap a name (not the Edit button) and it expands into which vehicles carry it
and when it was last actually done on each, with an **Open** link straight to
that vehicle. A vehicle that only has a schedule entry or a booked job for it
— nothing done yet — shows "not logged yet" instead of a date.

**Edit** covers four things at once, all in the same sheet:

- **Renaming** changes the name **everywhere**: every schedule entry, every
  booked job, every item on a past visit, and which job a booked part was for
  — on every vehicle, not just one. Typing back the name already showing still
  does something useful: it normalizes any stray-cased variant to that exact
  spelling. Renaming to a name that's already in use merges the two — if "Oil
  Chg" and "Oil change" were really the same job typed two ways, renaming one
  to the other folds them into a single row here.
- **Favorite** stars the name (★, shown right on its row) and puts it in the
  [service schedule's](#the-service-schedule) own dropdown, which offers
  favorites only. Nothing is favorited by default, including the common
  built-in suggestions — star the handful you actually keep on a schedule.
- **Usual parts (optional)** sets what this job usually takes, with the same
  parts picker used everywhere else. Pick or type this name anywhere —
  scheduling a job, logging one already done, or giving it its own [recurring
  interval](#the-service-schedule) — and if that record's own parts list is
  still empty, it fills in from here the moment the name matches. Anything
  already on the list, typed or picked yourself, is left exactly alone, and
  so is a schedule entry's own **Parts needed** once you've set one there —
  this is only ever the fallback default underneath that.
- **Applies to** scopes the name to particular vehicles, the same "pick none
  and it fits anything" idea [a part's fit list](#which-vehicles-a-part-fits)
  uses. A scoped name only offers itself in dropdowns on those vehicles; an
  unscoped one offers itself everywhere. It doesn't hide the name from the
  register itself, or from a vehicle it's already used on — only from where it
  gets *offered* next.

Editing a name that's only ever been derived from usage — never favorited,
scoped, or added by hand — creates its own saved entry the first time you
change any of this, same as any other edit.

**Merge** folds more than two names into one at once: tick the names that are
really the same job, tap **Merge**, and pick which spelling wins — everything
else picked rewrites to that one, everywhere, in a single pass. The winner
keeps its own name but picks up **favorite** from either side (favorited beats
not) and stays **unscoped** if either side was — merging is never how a name
quietly loses its reach. Either way, it doesn't merge *records* on any one
vehicle — two records with the same name on the same vehicle after a rename or
a merge are exactly what they were before, just agreeing on what to call it.

## The family login

The app asks for an email and password once on each device, and the device
stays signed in. **More > Sign out on this device** signs it out and
removes its copy of your records. Safari and the Home Screen app keep separate
logins, so each asks once.

There are two kinds of login:

- **The owner** can do everything, and approves what the others send in.
- **Everyone else** can see everything, and can add or change fill-ups and
  services, but theirs are sent for approval. They can fix or withdraw one
  until it's decided, and can't delete or change anything else.

What's waiting shows at the top of the owner's Garage page, to **Approve**,
**Decline** or fix first. Until it's approved it counts for nothing: not
mileage, MPG, due dates or parts. Approving saves it as if the owner had
entered it. If the owner has notifications on, their devices hear on
the next run when something new is waiting, between 7 in the morning and 10 at night.

What actually protects your records is `firestore.rules`: once published, the
database answers only the accounts listed there. Until then it's open to anyone who
finds it, and the sign-in screen offers **Not now**.

Setting it up, in this order so nobody is shut out:

1. In the [Firebase console](https://console.firebase.google.com/), open
   **Authentication**, press **Get started** if it's there, then under
   **Sign-in method** turn on **Email/Password** (not the email link).
2. Under **Users**, press **Add user**. Use an email you can open, since
   that's where a password reset goes, and a password you use nowhere else.
   Copy the new user's **User UID**.
3. Put the UIDs in place of this family's, in two files that have to match:
   the owner's in `isOwner()` and everyone else's in `isFamily()` in
   `firestore.rules`, and the same in `family.js`. A UID isn't a secret; the
   password is, and never goes in this repo.
4. Let the app's API key reach the sign-in service. In the
   [Google Cloud console](https://console.cloud.google.com/), with the same
   account and project as Firebase, open **APIs & Services > Credentials** and
   the key whose value is in `firebase-config.js`. If its APIs are restricted,
   add **Identity Toolkit API** and **Token Service API**. If it's restricted
   to **Websites**, list `https://YOUR-NAME.github.io/*` and
   `https://YOUR-PROJECT.firebaseapp.com/*`: browsers send only the site, not
   the page, so an address with a path on the end is refused. The sign is
   "Permission denied on the service" when signing in.
5. Sign in on every device you use. Don't go on until that works: once the
   rules are published there's no other way in.
6. If you use notifications, give the scheduled job its own key. In **Project
   settings > Service accounts**, press **Generate new private key**. On
   GitHub, under **Settings > Secrets and variables > Actions**, add a secret
   named `FIREBASE_SERVICE_ACCOUNT` holding everything in that file, then
   delete the file: it opens the whole database. Run **Actions >
   Notifications** as a test to check it.
7. Publish `firestore.rules` in the console under **Firestore Database >
   Rules**. Opening the app in a private tab should now ask for the login with
   no **Not now**.

The repo can stay public. The config in `firebase-config.js` only says where
the database is.

## Working offline

Firestore's own local cache is turned on, so the app keeps working with no
signal — which is the usual case standing next to a car. Whatever's already
been loaded stays readable, and anything logged offline is queued and sent
the moment a connection comes back. Nothing to turn on; it's on by default,
and a browser that can't do it (private browsing, a very old one) just falls
back to needing a connection, the same as before this existed.

A service worker separately caches the app itself — the page, its scripts and
stylesheet — so it still opens with no signal at all. While online it always
asks for the current version first and only falls back to its saved copy when
the network doesn't answer, so every device runs the same, matching set of
files; there's nothing to manage.

## Installing it like an app

The site has a manifest and icon, so a phone's browser offers **Add to Home
Screen**. Installed, it opens in its own window with no address bar, the same
as any other app — handy standing at the car, one tap from the home screen
rather than a bookmark to dig for.

**On an iPhone or iPad:** open the site in **Safari** (not Chrome — on iOS only
Safari can add a web app with its own icon), tap the **Share** button (the
square with an arrow), scroll down and tap **Add to Home Screen**, then
**Add**. It appears as **Garage** with the car icon. iOS saves the icon when
you add it, so if you added it before the icon changed, delete it from the
home screen and add it again to pick up the new one.

**On Android:** open the site in Chrome, tap the **⋮** menu, then **Add to Home
screen** (or **Install app**).

## Backing up your data

**More → ⬇️ Export data**, on the garage screen, downloads everything as one
JSON file: every vehicle and its services, schedule and fill-ups, the parts
shelf, the purchase log, and service names. Worth doing before a risky change
to the Firestore rules, or just now and again, since a shared login means anyone signed in can change or delete anything. Receipt
photos aren't included — fetching every service's own photos would multiply
the reads a lot for what's usually the least essential thing to have
offline, and they'd make the file large.

## Local development

No build step is required. Any static file server works, e.g.:

```bash
npx serve .
```

Then open the printed URL. Firestore reads/writes will work as soon as
`firebase-config.js` and the Firestore rules are set up (steps above).

`package.json` pins the Node version local tooling (`npx serve`, an editor's
Node integration, whatever you reach for) is expected to run on — Node 24+.
The app itself is still plain HTML/CSS/JS with no build step, served as-is;
the one dependency it lists (Playwright) is only for the test suite below,
never loaded by the app itself.

### Running the tests

```bash
npm install              # once, to pull in Playwright
npx playwright install chromium   # once, to fetch a browser for it to drive
npm test                 # everything
npm run test:unit        # just the fast, pure-function tests
npm run test:e2e         # just the browser tests
```

`tests/unit/` tests the pure functions in `stats.js` directly — no browser,
no Firestore, just inputs and outputs. `tests/e2e/` drives the real app in a
real (headless) browser, with every Firestore call routed to an in-memory
fake instead of a real project — so the suite runs offline, for free, and
never touches real data. `tests/fixtures/` holds those fakes, seeded with a
small garage; `tests/helpers/serve.mjs` is the shared setup (a local static
server plus the browser plus that routing) every e2e test starts from.
`tests/run.mjs` is what `npm test` actually runs — it finds every test file
and prints one pass/fail summary rather than one per file.

Among them, `pages-load.mjs` opens every page (including with the connection
dead), `speed.mjs` times them over a slow connection with years of records,
and `fuel-accuracy.test.mjs` checks the fuel figures against hand-worked ones.

`npm run check-data` reads your real garage, without changing anything, and
lists records that look wrong: a mileage that doesn't belong to its date, an
impossible price, a duplicate, a figure that's out of step.

A GitHub Actions workflow (`.github/workflows/test.yml`) runs the whole suite
on every push and pull request.

### What's in here

| File | What it does |
| --- | --- |
| `index.html` | The page shell — loads the stylesheet and `app.js`. |
| `app.js` | Screens, forms, and everything that talks to Firestore. |
| `stats.js` | The MPG, service-due and schedule math, kept free of Firestore and the DOM. |
| `import.js` | Reading fill-ups or service records out of a spreadsheet: matching columns, checking rows, and the preview before anything is saved. One flow, with a profile per record type. |
| `signin.js` | The family login: the sign-in screen, and remembering the device. |
| `photos.js` | Shrinking a photographed receipt down to something that fits beside its record. |
| — | The parts shelf, what a job uses, and the look-ahead all live in `app.js` and `stats.js` alongside the rest. |
| `xlsx.js` | A small .xlsx reader — unzips the file and pulls values out of the sheet XML, with no library. |
| `csv.js` | A CSV reader, for the "just export it as CSV" path. |
| `format.js` | Formatting money, miles, gallons, and dates. |
| `ui.js` | Modals, toasts, the QR code, and the MPG chart. |
| `manifest.json` | Name, icon and display mode for **Add to Home Screen**. |
| `sw.js` | The service worker that caches the app shell for a fast, offline-tolerant load. |
| `icons/` | The app icon: one SVG source, plus 192px/512px PNGs rendered from it for installers that want a raster. |
| `firebase-config.js` | Your Firebase project's config (you fill this in). |
| `firestore.rules` | The database rules to paste into the Firebase console. |
| `package.json` | Pins the Node version, and Playwright for the test suite — nothing the app itself loads. |
| `.nvmrc` | The same Node version, for `nvm use`. |
| `tests/` | The test suite — see [Running the tests](#running-the-tests). |
| `.github/workflows/test.yml` | Runs the test suite on every push and pull request. |
