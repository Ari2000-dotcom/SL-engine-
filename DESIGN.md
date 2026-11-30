---
name: Desk Modern
description: RMS stop-loss monitor styled after VS Code Dark Modern. One signal (stop-loss state), everything else quiet.
colors:
  background: '#3c3c3c'
  surface: '#1e1e1e'
  surface-chrome: '#3c3c3c'
  surface-raised: '#37373d'
  input: '#3c3c3c'
  outline: '#252526'
  outline-strong: '#474747'
  on-surface-high: '#e0e0e0'
  on-surface: '#cccccc'
  on-surface-variant: '#9d9d9d'
  on-surface-dim: '#858585'
  primary: '#0e639c'
  primary-text: '#3794ff'
  on-primary: '#ffffff'
  selection: '#37373d'
  error: '#f85149'
  error-text: '#ff8a80'
  error-container: '#332323'
  on-error-container: '#ffb4ab'
  warning: '#cca700'
  warning-text: '#e2c08d'
  warning-container: '#2f2c1b'
  success: '#73c991'
  side-buy: '#3794ff'
  panel-strip: '#303031'
  side-panel: '#252526'
  activity-bar: '#333333'
  accent-line: '#007acc'
  side-sell: '#f1a3c7'
typography:
  body:
    fontFamily: Geist
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  grid-cell:
    fontFamily: Geist
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 28px
  figure:
    fontFamily: Geist Mono
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 28px
  group-label:
    fontFamily: Geist
    fontSize: 12px
    fontWeight: '600'
    lineHeight: 16px
    letterSpacing: 0.04em
  tag:
    fontFamily: Geist
    fontSize: 11px
    fontWeight: '600'
    lineHeight: 16px
    letterSpacing: 0.04em
rounded:
  sm: 2px
  DEFAULT: 2px
  search: 6px
  panel: 6px
spacing:
  unit: 4px
  inset: 10px
  row: 28px
  bar: 32px
  panel-gap: 5px
---

# Design System: RMS Desk (SL Guardian), Desk Modern

## 1. Visual Theme & Atmosphere

**"Desk Modern": the RMS desk laid out like the team's own VS Code (Dark+ with floating panels).**
All values below were measured from a screenshot of that VS Code window:

- **Window:** grey `#3C3C3C`, which is also the title bar and the status bar. It shows as 5px gaps between panels.
- **Panels:** float on the window with 6px corners and a 1px `#252526` border.
- **Panel tops:** a `#303031` header strip, like an editor tab bar. The body is `#1E1E1E`; footers and
  summary strips use the side-panel grey `#252526`.
- **Activity bar:** its own `#333333` panel on the left.
- **Window tabs:** a panel of their own, in the tab-bar grey, with the active tab in `#1E1E1E`.
- **Status bar:** closes with a thin `#007ACC` blue line.

Colour is reserved for one question: **does every open leg have a working stop-loss?**

- **Density: 8.** Rows are 28px with a faint zebra (`#212121`), so one order can be followed across twenty columns.
- **Variance: 2.** Activity bar, editor-style window tabs and a status bar, exactly where VS Code puts them.
  Tabs stay on one line and the strip scrolls sideways.
- **Motion: 2.** The only loop is a small dot beside the "No SL" chip that fades in and out while
  anything is unprotected. It is off under `prefers-reduced-motion`.
- **Order book by action.** By default the order book is grouped into:
  1. **Open without stop-loss** (red spine)
  2. **Working** (blue spine)
  3. **Executed**
  4. **Cancelled and rejected** (folded)

  "By time" switches back to the plain terminal list. The view and the folded groups are remembered.
- **Always on.** The sign-in renews every 20 minutes and survives server restarts, and the screen is
  asked to stay awake.

## 2. Color Palette & Roles

### Neutrals (VS Code Dark+, measured)

| Role | Hex | Use |
|---|---|---|
| Window | `#3C3C3C` | Background, title bar, status bar, the gaps between panels, inputs |
| Activity bar | `#333333` | The left icon rail, a floating panel |
| Panel strip | `#303031` | Panel headers and the window-tab bar (VS Code tab bar) |
| Side panel | `#252526` | Panel borders, footers, summary strips, filter bands, grid headers |
| Editor surface | `#1E1E1E` | Panel bodies and grids, and the active tab |
| Zebra | `#212121` | Every other grid row |
| Hover / selection | `#2A2D2E` / `#37373D` | List hover / selected row (with a `#007ACC` outline when picked) |
| Rule / divider | `#2D2D2D` / `#474747` | Grid lines / section dividers |
| Ink high / ink | `#E0E0E0` / `#CCCCCC` | Figures and headings / body text |
| Ink 2 / ink 3 | `#9D9D9D` / `#858585` | Labels / cancelled rows (4.9:1) |
| Blue | `#007ACC` line, `#0E639C` button, `#3794FF` text | Focus, status line, primary button, working orders |

### The stop-loss signal (reserved: nothing else may use these hues)

These are VS Code's error, warning and added colours, applied the way a diff shows a removed line.

| State | Edge / text | Row | Tag | Shown as |
|---|---|---|---|---|
| **Alarm**: no stop, rejected, cancelled, wrong side | `#F85149` / `#FF8A80` | `#332323` | `#4B2A28` fill, `#7A3330` edge, `#FFB4AB` ink | Dark red row, 3px red edge, "NO SL" tag |
| **Caution**: partial, over-covered, too far, unverified | `#CCA700` / `#E2C08D` | `#2F2C1B` | `#3D3612` fill, `#6B5C12` edge | Olive row, 3px yellow edge |
| **Guarded**: protected | `#73C991` | none | none | "✓ SL placed" text |
| **Waiting**: grace period, stale data | `#9D9D9D` | none | outlined | Never green |

Charts use the same hues mixed 40 to 65% into the surface, as thin bars and a thin ring, never as large blocks.

### Side (buy / sell): outlined tags, never row colour

BUY is `#3794FF` and SELL is `#F1A3C7`. Neither may be yellow (caution) or red (alarm). CE and PE use
neutral ink.

## 3. Typography Rules

- **Interface: Geist** (Google Fonts, self-hosted via `@fontsource-variable/geist`). 13 to 14px, weight
  400, 500 for symbols and headers, and 600 only for tags and group labels.
- **Figures: Geist Mono** (Google Fonts, `@fontsource-variable/geist-mono`). Every quantity, price, strike,
  time, duration and order id is mono with tabular digits, so columns line up digit for digit like code.
- **Group labels:** 12px uppercase with +0.04em tracking, the way VS Code titles its side panels.
- **Banned:** Inter, serif fonts, weight 700 or above in grids, and text below 11px.

## 4. Component Stylings

- **Grid rows:** flat with 1px `#2D2D2D` rules and no radius. Hover is `#2A2D2E` and the picked row is
  `#37373D` with a `#007ACC` outline. State is shown by a row wash plus a 3px left edge.
- **Group header rows:** a `#252526` band with a coloured 3px spine, an uppercase label, a mono count pill
  and one line of help. Click to fold.
- **SL cell:** a "NO SL" tag (2px radius, red outline), "✓ SL placed" in green, "SL hit" in yellow, and
  "Closed" or "SL order" in dim ink.
- **Tags and pills:** 2px radius and outlined; never a solid coloured block.
- **Buttons:** `#3C3C3C` fill with no visible border and 2px radius (hover `#45494E`). The primary button is a solid `#0E639C` (hover `#1177BB`).
  Active presses down 1px.
- **Segmented toggle** ("By action" / "By time"): VS Code style, with the active half filled blue.
- **Status bar items:** a dot and a word ("Desk online"), never a filled badge.
- **Action columns** (Acknowledge, Edit): pinned to the right edge of their grid, so they never scroll
  out of reach.
- **Loading:** skeleton blocks the size of the grid, never spinners.

## 5. Layout Principles

- The frame is VS Code's: a 48px activity bar, a title bar with a centred command search, a 35px tab
  strip, the content area and a status bar.
- Grids use the full width, and only the instrument or reason column flexes. Long reasons truncate with a tooltip.
- Order flow is one line per fill: contract | executed | stop-loss | time to SL. The last column never
  wraps.
- Below 760px the activity bar becomes a drawer, the window tabs hide, and grids scroll inside their pane.

## 6. Motion & Interaction

- Only `opacity` and `transform` are animated.
- New incidents flash once (2.4s), play a two-tone beep and post a desktop notification.
- Keyboard first: arrow keys move the picked row, number or F keys switch pages, and Ctrl+K searches.

## 7. Anti-Patterns (Banned)

- Red, yellow or green used for anything other than stop-loss state.
- Tinting rows by buy or sell.
- Showing stale or unverified data in green.
- Pure black backgrounds, pure white body text, or large saturated areas (solid red rows, fat chart rings).
- Gradients, glows, purple, emojis, Inter or serif fonts.
- Window tabs or status cells that wrap onto two lines.
- A session that times out while the desk is open.
