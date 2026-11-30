# UI cleanup plan: removing the "AI slop"

Audit of all ten pages (Overview, Account books, Order book, Order flow, Analysis, Open legs, Incidents,
Clients, Connections, Risk settings) plus the frame. Each item says what is wrong, where it lives, and the
fix.

## A. Words

| # | Problem | Where | Fix |
|---|---|---|---|
| A1 | Filler subtitle under almost every panel title, restating the title ("Stop-loss exceptions that need attention", "Breakdown of all open legs", "Protection and feed status by client", "All open legs by status", "Longest wait for a stop-loss today", "Open stop-loss alerts") | `Overview.tsx`, `Analysis.tsx` | Delete them. Keep a subtitle only where it adds a fact (heatmap: "worst gap, per half hour, IST") |
| A2 | Summary-strip hints that repeat the label or say nothing ("Missing or invalid", "Coverage or trigger issues", "All verified", "All feeds reporting", "No broker feed errors", "Unprotected until SL placed", "Fills with no stop yet", "Missing or weak stop-loss", "1 desk", "N critical") | `Overview`, `Legs`, `Incidents`, `Clients`, `Accounts`, `Analysis` | Keep hints that add a number or time ("8 not acknowledged", "oldest 41m"). Drop the rest |
| A3 | Five names for one state: Unprotected / No stop-loss / No SL / Critical / Need attention. And it is **wrong** on Account books: legs with no stop are labelled "4 need review", but "review" is the amber state | `ClientBoard.tsx`, `Incidents.tsx`, `Clients.tsx`, `Overview.tsx` | One vocabulary everywhere: **No SL** (red), **Review** (amber), **Protected**, **Waiting** |
| A4 | Vague or mismatched names: "Unusual activity", "Review all alerts", "Avg time to fix"; the nav calls the Clients page "Accounts" and the accounts page "Connections"; "All open legs" | `Analysis.tsx`, `Incidents.tsx`, `Shell.tsx` | "Open alerts", "All incidents", "Avg time to SL"; nav "Clients" and "Connections"; "Open legs" |
| A5 | Internal ids leak into the UI: "no sl · c1", "kolkata · c1", "Angel One · c1-ANGEL · Angel One" | `Analysis.tsx`, `Clients.tsx`, `AccountAdmin.tsx` | Show the client name and the broker login; never the internal `c1` ids |
| A6 | Raw lowercase status codes in text ("no sl", "sl rejected") | `Analysis.tsx` | Use the proper status labels |
| A7 | A sentence crammed into the grid footer ("Showing 1–8 · loss if hit runs from the average price…") | `Legs.tsx` | Footer shows "1–8 of 8"; the explanation moves to the "Loss if hit" column tooltip |
| A8 | A long explanation line on Connections | `AccountAdmin.tsx` | Short: "Auto sign-in accounts need nothing daily. Zerodha without auto sign-in needs a token each morning." |
| A9 | Status bar padding text: "Read-only monitoring" | `Shell.tsx` | Remove it |

## B. Visuals

| # | Problem | Where | Fix |
|---|---|---|---|
| B1 | Letter avatars on every client, all showing the same "A" (every client code starts with AAC), tinted red | `ClientBoard`, `Book`, `Clients`, `tables` | Remove client avatars |
| B2 | Overview header: a date eyebrow (the clock is already in the title bar) and two big buttons that repeat the navigation and the "View all" link | `Overview.tsx` | Remove both |
| B3 | Donut chart with a number in the middle: the stock dashboard cliché, and a big coloured ring | `Analysis.tsx` (`Donut`) | Replace with a single thin stacked bar plus a four-row legend |
| B4 | P&L shown in green and red, and long quantities in blue. Green and red are reserved for stop-loss state | `ClientBoard.tsx`, `Book.tsx` | Neutral figures with a +/− sign |
| B5 | Raw broker symbols ("NIFTY08DEC2626750CE") in "Slowest instruments", while every other screen shows "NIFTY 08 DEC 26 26750 CE" | `Analysis.tsx` | Use the shared contract label |

## C. Order of work

1. Words (A1 to A9).
2. Visuals (B1 to B5).
3. Type-check, build, then check every page in the browser and tick each item off below.

## Status

- [x] A1  - [x] A2  - [x] A3  - [x] A4  - [x] A5  - [x] A6  - [x] A7  - [x] A8  - [x] A9
- [x] B1  - [x] B2  - [x] B3  - [x] B4  - [x] B5
