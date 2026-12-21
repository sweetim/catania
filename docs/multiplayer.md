# Multiplayer Guide

[Back to README](../README.md) | [Gameplay guide](gameplay.md) | [Testing guide](testing.md)

Play with a shared board and three or four human or computer players. Human
players use private phones; computer opponents run automatically on the host.
The shared screen hosts the game without occupying a player seat.

## Host And Join

1. Open the deployed website on the shared screen and choose **Play across devices**.
   This screen immediately becomes the shared board and connects through PeerJS Cloud;
   it runs the rules and holds the full game in memory.
2. Connect all devices to the same local network; a wired Ethernet host and Wi-Fi
   phones can work together. Each human player scans the displayed
   QR code with their phone's camera, opens the link, and enters a distinct name.
   Scanning the invitation does not connect the phone to Wi-Fi.
   Phones can also scan without leaving the app: choose **Scan to join a board**
   beside **Play across devices** on the home page and point the camera at the
   host's code; the scanned invitation opens the same join flow. In-app scanning
   needs an HTTPS page with camera permission (it is unavailable on plain-HTTP
   LAN development URLs, which instead show guidance to use the phone's camera).
   The copy icon immediately after the invitation URL copies the same link and shows
   a checkmark with **Copied** for two seconds. If clipboard access fails, select the
   URL to copy it manually.
3. Admit each human player on the board, or choose **Add computer** to fill a seat
   without a phone. Use **Remove** beside any player to free their seat before starting.
   Select a computer's name to rename it; names must be distinct and contain 1-20
   characters. Color-tinted avatars appear before names: a person for human players
   and a robot for computers.
   The lobby shows how many players are still needed and marks the fourth seat as
   optional. A pending join request appears with its username and **Admit** /
   **Decline** buttons in place of an open seat, so the roster never needs scrolling;
   it does not count until admitted. **Start game** becomes
   available with three or four total players and every human connected; disconnected
   humans are named in the readiness message. Turn order is randomized.
   The host's island preview shows the map that will be used.
   The host chooses **Original**, **Seafarers** (Heading for New Shores),
   **Four Islands**, **Fog Islands**, **Foggy World**, **Mystery World**, or
   **Custom World** under **Game version**; Original is the default.
   Changing the version regenerates the preview and synchronizes the choice to all
   phones without changing the roster. With **Custom World** selected, the
    **Customize the map** dialog opens to edit terrain counts, fog, sabotage, and
    the tornado
   without taking space from the island preview (reopen it anytime via the
   **Customize** button in the map's bottom toolbar or by choosing **Custom
   World** again); phones receive the configuration with the snapshot but cannot
   change it. Select the gold **VP** badge in the map's
   zoom bar to choose **Victory points to win** from **3 to 13**. The map, phone lobby summaries,
   help, and victory checks use this target. It stays fixed during play and is
   preserved when resetting the game or returning to the lobby for a rematch.
   Changing the game version resets it to that scenario's default: **10** for
   Original, **13** for Seafarers, and **12** for the other scenarios.
   Shuffling or loading a map code does not change it; map codes describe only the
   island, not the victory target. Phones cannot change the target.
   All scenarios use the rules described in the
   [gameplay guide](gameplay.md#seafarers-heading-for-new-shores). Fog discoveries
   appear on every device, but the hidden discovery deck remains with the host.
    Choose **Shuffle** to generate another island before starting. Every generated
    map has a **map code** shown beside **Shuffle**: entering or pasting all 8
    characters automatically rebuilds that exact island; Enter also submits the
    field. Use the same game version as the original. The code stays host-only;
    phones never receive it. Player changes and
    theme selection preserve the map; **Start game** uses the exact preview, including
    its terrain, number tokens, ports, and initial robber location. Phones cannot shuffle.
   The **Theme** button sits in the map's zoom bar, just as in single-device play,
   and opens the theme gallery in a dialog. Selecting a theme updates the map immediately
   and synchronizes the theme to connected phones so their resource cards match the shared table.
   On desktop, the map fills the left column, with the invitation above the player
   controls on the right. The panels fit the viewport without page scrolling.
   A 16-pixel gap separates the navigation from the lobby panels at every screen size.
    Mobile stacks the map, invitation, and players and allows scrolling. No connected-status
    line appears in the header; connection failures and recovery controls
    remain visible.
4. Place settlements, cities, and roads, and move the robber on the shared board.
   Select a build on the active player's phone, then confirm its location
   on the board; the confirmation shows the acting player's name and color. Phones keep their own cards visible and handle rolls, discards,
   trades, theft choices, development cards, and ending turns. Computers handle their
   own placements, turns, discards, and trade responses automatically; board input is
   disabled during their turns. Seats cannot be added, removed, or renamed mid-game.
   In Seafarers, ships and pirate moves also use the shared board. Choose **Build
   ship** or **Move ship** on your phone, then select and confirm on the board;
   moving a ship requires selecting its source and then its destination.
   During setup or Road Building, choose roads or ships on the phone or in the
   board footer. Gold-resource choices stay on the eligible player's private phone,
   including when it is another player's turn. The host cannot choose private
   gold resources, and phones cannot place or move ships directly.

## Shared Board Screen

Active gameplay shows public player seats and three separate compact status islands side by side above the island, using the same
player cards, bank supply, dice faces, cumulative dice-roll chart, and map as single-device play. On tablets and desktops, the three islands sit side by side in one row — status (active-player color dot with turn badge and public dice faces), dice analysis (live full-game 2-12 dice roll distribution), and bank cards (resource and development bank supply) — while narrower phones stack the islands cleanly above the map. The map fills the remaining viewport
without page scrolling. On tablets and larger screens, all seats fit without
horizontal scrolling; narrow cards place the name above a horizontal row of counts.
On phones, the player strip scrolls horizontally while the map remains visible.
Theme, zoom, and placement confirmation stay on the map. During play, the header
between the logo and the **Game** dropdown shows the game's **map code**; clicking
it copies the code for replaying this island later. The code stays host-only, and
the header shows no connected-status line; connection failures and recovery
controls remain visible.
The header uses the same
**Game** dropdown as single-device play, in both the lobby and the game.
**Language** changes this device's interface language.
**Help** includes the rules, build costs, development-card reference, and
shared-board/private-phone guidance. **Settings** is available on the shared
screen, on each private phone (including the landing page before connecting),
and in the host menu; it controls blocked settlement markers, whether
water fills the map, and a short vibration when the turn arrives at that device's
player. These preferences are saved in this browser and shared with single-device
play.
During play, the host can choose **Reset game** and confirm to restore the
original setup, island, players, and turn order on every connected screen.
All pieces, hands, rolls, trades, and pending actions are cleared. The room,
invitation, seat credentials, and device preferences stay intact; disconnected
players can rejoin their existing seats in the reset game. Player phones cannot
reset the game. Cancelling leaves the current game unchanged.
The host can also choose **Return to lobby** and confirm to end the current game
at any time, not only after a victory: every connected screen returns to the
lobby with the same island (including its map code and preview) and the same
players, seats, and reconnect credentials, ready to admit changes and start
again. All game progress is lost; player phones cannot return the room to the
lobby. Cancelling leaves the current game unchanged.
During play, the host can also choose **Table activity** from the **Game** menu
to review the recent public log in a dialog, or **Show invitation** to reopen the room's
QR code and invitation link in a dialog, so a lost phone can scan or open it
and rejoin a disconnected seat (see [Reconnect A Phone](#reconnect-a-phone)).
**Leave room** opens the existing confirmation: leaving as host notifies connected
phones and closes the room for everyone (displaying a **Room closed** dialog on
phones), while leaving as a player keeps their seat reserved while the host stays
open. Escape, clicking outside, or tabbing away dismisses the menu; closing its
dialogs returns focus to **Game**.

Player seats show numbered colors, public points, card counts, played Knights,
connected roads, and awards, with the same active-turn and public-score-leader
highlights as single-device play (plus stat-change bumps and award-claim pops).
Disconnected human players are marked. During active attention phases (discards,
gold selection, theft, robber/pirate movement, Road Building, or active build
placement), a compact floating phase pill appears over the board mat (with urgent
styling for discards, robber/pirate movement, theft selection, volcano alchemy,
and sabotage), and brief
public event callouts announce claimed or stolen awards, island bonuses, played
development cards, robberies, sabotage, and bank shortages. Dice rolls finish
tumbling before matching tiles highlight and harvest bursts play, and accurate
bank-shortage production filtering is applied. The shared screen has no regular
build controls, private hands, or view tabs.
In Seafarers, the map footer includes the free road/ship choice when needed and
the pirate's off-board move during robber/pirate movement.
With the Custom World tornado enabled, a seven makes the shared board show the
tornado sliding to its neighbouring hex and the destruction where it lands. A
tornado under fog is neither drawn on the shared board nor published in phone
snapshots until its cell is revealed.
Build selection, turn guidance, rolls, and private actions remain on players' phones.

## Private Player Screen

The turn panel's **Game** dropdown contains **Help**, **Players & bank**, **Table activity**,
**Settings**, **Language**, and **Leave room**.
Single-device handoff controls are omitted from private phones.

A separate player-summary card sits above the hand, showing your seat number,
name, resource and development-card counts, played Knights, connected roads, and
your total victory points as **VP** followed by one number. It uses the shared player row, including active-turn and
public-score-leader highlights and awards. On narrow screens, the counts wrap onto
a second row.

The private screen uses the single-device hand sidebar's heading, resource-card
count, illustrated resources (with zero-count resources dimmed so owned cards stand out),
and a single score combining public and hidden points.
The hidden score stays on your device only. **Build a little bigger** presents
build and card-purchase tiles in a compact two-column grid with icons and
affordability-aware resource costs, followed by **Make a trade**. On screens
700 pixels wide or larger, this section is collapsible and starts open; on
narrower mobile screens, the heading and toggle are omitted so the controls stay
directly visible. On portrait phones, your hand scrolls above the pinned turn/dice
panel; on landscape phones, tablets, and wider screens (`min-width: 700px`), the
player summary spans the top while the hand and turn controls sit side by side in
two columns without page scrolling. Active turns highlight the turn panel with your player accent color and a brief
turn-arrival pulse. During settlement setup, **Place your settlement on the shared
board** appears as the title of the instruction card, without a separate banner.
Other board-placement phases (road setup, robber/pirate moves, Road
Building, or active builds) display an animated banner prompting you to act on
the shared board (with a one-tap **Cancel** button during normal build modes).
Resource gains appear as dealt-card badges in your hand, and roll gains also
appear in the dice tray. Phones do not show a separate collection pop-up. Rolled
sevens highlight the dice tray and wait for dice to settle before opening the
discard dialog, and buying a development card opens a **Development card drawn**
reveal dialog. Gold resource choices open in a modal dialog (with a **Choose
gold** shortcut in the turn controls if dismissed, and queued waiting instructions
when another player picks first). Each resource row shows how many you have and
lets you adjust your picks if the resource is in stock. The **Collect** button
stays at the bottom and becomes available once you've made all your picks.
Starting or resetting a game takes phones
straight to setup without a separate notice. Returning to the lobby or closing
the room is reported on the resulting screen. Phase
guidance uses the same green instruction panel as single-device play, with
placement directions referring to the shared board. When a long
instruction wraps past two lines on a phone, tap the toggle button in the instruction
card to expand or collapse the full text. Build-unavailable explanations appear neatly
beneath the two-column build grid.

Owned development cards appear directly in the hand as the same grouped list of
icons, names, counts, and descriptions used in single-device play. The list is hidden
when empty. Selecting a row opens its grouped inspector, automatically choosing a copy
eligible by purchase turn when available, showing status badges and specific disabled
reasons, and using illustrated resource cards for Monopoly. A long list scrolls with the
rest of the hand; owning cards does not change the build layout or stretch the hand panel.

Use **Game > Players & bank** or **Game > Table activity** from the turn menu to inspect
all players, bank counts, or recent public table activity in a dialog at any time. Discard, theft, and
incoming trade choices open in dialogs (without interrupting another open dialog on an
off-turn phone); dismissing one keeps its action available
in the turn controls, even while builds are collapsed. Off-turn phones show trade-aware turn
instructions, vibrate briefly when a new incoming trade arrives (if vibration is enabled),
and display a live status badge on **View trade** (unanswered, accepted, proposed, declined,
or ready response count for the offerer). Dialog contents can scroll on
small screens with sticky action bars. Trades use illustrated **Bank & ports** selectors
defaulting to an affordable resource with rates, counts, an exchange preview, and a warning
when an open player trade will be withdrawn, or **Player trade** with **Request cards** and
**Exact offer** choices. Open trades show the requester's hand count, any active countdown,
every opponent's response (including disconnected status), proposed prices, and
missing cards; responders who lack requested cards see the missing cards directly without a
price stepper, and reopening **View trade** after responding displays and prefills the
submitted response. **Change offer** edits a draft in the current trade mode (**Request
cards** or **Exact offer**); closing it leaves the original offer
and responses unchanged. Choosing a trade partner or a theft victim opens a
**Cancel** / **Confirm** dialog showing your name and color before sending the
action; **Buy a card** opens a compact **Cancel** / **Buy** dialog showing only
the card cost. Concurrent trade actions (**Complete trade**, **Withdraw**, **Change offer**,
and responses) survive unrelated version bumps such as another player answering, while still
blocking stale confirmations if the trade or chosen partner's price changes. A
completed trade shows a receipt over each partner's resource cards; other players
can see the exchange in **Table activity**. An offer that ends while you're
viewing it closes the dialog without showing a banner.
Development cards
remain selectable for inspection, including hidden victory points and cards that
cannot yet be played; eligible action cards are confirmed in the same dialog.
Resource-affecting choices show your hand, and discards show selected and remaining
counts. Only your own development cards and exact resource counts are shown. The
host checks the state version of submitted choices, so an outdated dialog cannot
silently apply its selection to a changed game; if a theft confirmation fails on a
stale version while the theft phase remains active, the victim picker reopens with
the error message.

New rolls animate the actual dice received from the host without delaying game
state or computer turns, and show any resources you gained from that roll right
inside the dice tray while pulsing the newly arrived cards in your hand.
Reduced-motion settings skip the animation, and reconnecting shows the current
result without replaying an old roll.

Successful thefts show a dismissible private notice on both involved phones:
the victim sees who robbed them and the exact card lost (**-1**), and the thief
sees who they stole from and the card gained (**+1**). Robbery, Monopoly,
sabotage and completed-trade notices appear one at a time over the resource
cards, without moving the hand, build buttons, or turn controls. They disappear after
five seconds on-screen or on manual dismissal. Off-screen notices wait until
scrolled into view.
Robbery and Monopoly show the resource and signed count beneath their titles.
The **Sabotage** notice names the attacker and explains what happened in one
sentence beside the affected piece. Tornado damage never raises a Sabotage
notice.
The trade receipt shows **You gave** and **You received** side by side.
Public log entries remain generic and the shared
board receives no private theft details. Theft events and notice dismissals survive
reconnecting in the same page; reloading the page resets local notice dismissals.

## Player Profiles And Map Codes

Each phone keeps named player profiles in its own browser storage under
`catania.profiles`, with the selected one remembered separately. On opening an
invitation with no profile selected, the phone asks **Who's playing?**: create
a profile, continue as an existing one, or **Rename** one. The selected
profile's name prefills the join form (still editable, for example when
another seat already uses that name). The shared board never asks for a
profile: it hosts no seat and records no stats.

Before joining, **Menu > Profile** also provides a trash icon beside each name.
Confirming deletion removes its local stats and history; deleting the selected
profile requires choosing or creating one. Profile management is not available
from connected-room or in-game menus, so the profile stays fixed during play.

When a game ends, the phone records one finished game into the selected
profile: games played, wins, and total victory points. The same game is never
counted twice, even after reloading or reconnecting. The phone also saves the
game ID, map code, version, completion date, outcome, final points, and turn
count in its local profile history. The host includes the map code in finished
game snapshots; full profile histories are never sent back to the host. Open
**Menu > Profile > Game history** before joining or from single-device play
to replay an island in single-device setup. The shared board then
asks each connected human phone to share its totals, and the victory panel on
the shared screen shows the winner's history, such as *Player history: 12
games / 5 wins / 148 total points*. Nothing is shared while a game is running,
computer seats have no profile, and the line simply stays hidden when the
winner is a computer or a phone has not replied (for example, it is offline).
A disconnect followed by **Reconnect** after the win still delivers the stats.

Profile totals are self-reported by each phone and trusted like the rest of the
host model: they never include cards, resources, or any live game information,
and they are shown only for the finished game's winner. Clearing the phone's
browser storage clears its profiles; the shared board keeps nothing beyond the
current room.

Every island also has a **map code** (see the [gameplay guide](gameplay.md#map-codes)).
The lobby shows the code beside **Shuffle**, and the shared board's victory
panel repeats the finished game's code so the island can be replayed in a later
room by entering the code before starting.

## Reconnect A Phone

A disconnected phone can use **Reconnect** or reload the invitation in the same
tab. Returning a backgrounded or offline phone tab to the foreground also probes
the host for the latest snapshot so missed updates (such as a robber-move theft
prompt) arrive immediately, and automatically reconnects if the direct channel went
silently unresponsive. Its room-specific reconnect credential is kept in `sessionStorage`; clearing
that storage, changing browsers, or opening a new tab can lose access to the
seat. A stored credential, not a name, authorizes this reconnection. Admitted
phones can reclaim their existing seats while the original host remains open;
there is no mid-game replacement player.

A phone that lost its credential entirely (closed progressive-web-app session,
cleared storage, a new tab, or a different device) can still rejoin both the
lobby (including when all four seats are filled or after returning to the lobby)
and a running game: the host displays the room's QR code and invitation link
in the lobby or via **Game > Show invitation** during play (which also refreshes
the host's PeerJS signaling connection without interrupting active players; if
host signaling drops while a game is running, the shared board shows a
**Reconnect** button on both the status bar and inside **Room invitation**), and
the phone joins with its name as usual. When the joining phone's device profile id or entered
name matches a **disconnected** human seat, the host reclaims that seat for it
automatically without needing host admission again and issues a fresh seat
credential; the previous credential stops working. Scanning or reopening the
invitation from the same device profile and name also replaces a stale or
half-open connection automatically and revokes the previous connection. An
unrelated phone whose profile and name match no disconnected seat is refused
after the game starts until the host returns the room to the lobby.

Removing a human from the lobby revokes their seat credential. Their phone receives
a removal notice and stops retrying automatically; **Reconnect** requests fresh
admission instead of restoring that seat. An offline removed phone has its old
credential rejected when it reconnects and can then request admission again.

## Offline Personal Hotspot & Local Wi-Fi (Mobile App)

The native iOS and Android app (`co.timx.catania`) includes an embedded local
HTTP/WebSocket module (`mobile/modules/catania-local-server/`) that hosts rooms
directly over a personal hotspot or local Wi-Fi network without internet access:

1. Open Catania on the host device and choose **Play across devices**. When the
   device is offline (or PeerJS Cloud signaling cannot be reached), the host
   switches to **Local hotspot / Wi-Fi** automatically. You can also toggle
   between **Local hotspot / Wi-Fi** and **Online** inside the invitation card
   (in the lobby or under **Game > Show invitation**) without resetting the room
   or disconnecting seated players.
2. Turn on the phone's personal hotspot and connect at least one other device,
   or join the same local Wi-Fi. On iOS (`bridge100`) and some Android versions,
   the hotspot IPv4 address appears only after at least one client connects; the
   app polls every two seconds and provides **Refresh network**. If multiple
   private LAN addresses are active (for example, both hotspot and Wi-Fi), pick
   the intended one from the **Local network** selector.
3. Guests with the Catania mobile app scan the QR code using **Scan to join a
   board** (connecting through the native WebSocket client while keeping saved
   profiles, game history, and haptics on `https://catania.timx.co`). Guests
   without the app—or using the phone's system camera—open the
   `http://<lan-ip>:<port>/?multiplayer=1#host=...&secret=...&local=...` link
   directly in Safari/Chrome; the host serves the bundled standalone web app
   over HTTP and accepts same-origin `ws://` connections with zero internet.
4. Only private LAN and loopback IPv4 addresses (`10.0.0.0/8`, `172.16.0.0/12`,
   `192.168.0.0/16`, `169.254.0.0/16`, `127.0.0.1`) on ports `1024–65535` are
   accepted for local invitations. On iOS, Local Network permission
   (`NSLocalNetworkUsageDescription`) and `NSAllowsLocalNetworking` are declared;
   on Android, the local WebSocket client uses raw sockets with private-IP
   validation so global cleartext traffic does not need to be enabled.

Because `catania-local-server` contains native Swift and Kotlin code, it takes
effect in EAS/native builds (`bun run mobile:build:ios` /
`bun run mobile:build:android`), not in Expo Go. Web/PWA hosts keep using
PeerJS Cloud signaling.

## Privacy And Trust

The host screen renders a public projection, and each phone receives only public
state plus its own private hand, score, and theft events involving that player.
Other phones do not receive its private hand or uninvolved theft details. The
trusted host browser still holds all hands. The host validates identities,
actions, versions, and rules; dice and other random outcomes are resolved there,
not on player phones. The shared board is a trusted input device: physical access
lets someone place pieces for the active human player. Computers' hands are not
sent to phones or displayed on the board. Phones cannot place pieces or
impersonate another player. Player-profile totals are shared only after a game
finishes, only with the host, and contain no live game information; map codes are
public island identifiers, not secrets.

## Network Requirements

PeerJS Cloud supplies connection signaling. It does not run game rules or store
gameplay. Google STUN (`stun:stun.l.google.com:19302`) helps browsers discover
reachable addresses while retaining local connection candidates. STUN receives
address-discovery traffic, not game messages, invitation secrets, or seat credentials.
Gameplay uses direct, encrypted WebRTC data channels with raw UTF-8 JSON framing;
no TURN relay is configured. Phones receive compact phone-tailored snapshots
(omitting the host's SVG board graph and board-only targets, and capping the recent
activity log to 12 entries) on join, game start, reset, or lobby return, followed
by small incremental state deltas during play. Off-turn phones receive no message
when the active player toggles a build mode, and any version-gap mismatch triggers
an automatic single-peer resync snapshot without disconnecting.
The website and QR image
are served/rendered by this application; no online QR-generation service is used.
Internet access is needed to load the deployed site and for signaling when joining
or reconnecting; STUN discovery also uses an external service. This is not an entirely
offline or entirely Vercel-only system. Public PeerJS and STUN service availability
is outside this application's control. Local candidates may still connect if STUN
is unreachable.

Guest Wi-Fi isolation, VPNs, firewalls, browser network restrictions, or suspended
phone tabs can interrupt or prevent connections. There is no relay fallback.
STUN does not guarantee connectivity or bypass device isolation.

Connection errors distinguish these stages:

- **PeerJS signaling unavailable or timed out:** check internet access and keep
  both pages open. For an unavailable target, use the current host invitation.
- **Waiting for the host's connection answer:** the player registered with
  signaling, but no host answer was applied before the timeout. Keep the host
  active and use its latest invitation; this is not proof of a Wi-Fi failure.
- **Host answered, but direct WebRTC timed out or failed:** check device firewalls,
  VPNs, guest/client isolation, and browser network restrictions. Ethernet is supported;
  switching the host to Wi-Fi is not inherently required.
- **Connected, but waiting for initial game state:** the data channel opened, but
  no valid initial snapshot arrived. Keep the host browser active. Admission is
  separate: a waiting-for-admission snapshot already counts as a working connection.

Direct-connection errors include ICE connection and candidate-gathering states when
available, without addresses, session descriptions, invitation secrets, or credentials.
Automatic and manual retries clear the previous error when a fresh attempt begins.
Refreshing the host destroys the room; reload only the player page when retrying
an invitation in a reused tab.

## Room Lifetime And Limits

Keep the host tab open and its device awake. Closing or refreshing the host loses
the room and game; host migration and saved-game recovery are not provided. Use
**Game > Return to lobby** to end a game and start another on the same island
with the same players in the same room.

## Deploy To Vercel

Import this repository into Vercel. [`vercel.json`](../vercel.json) selects
`bun run build` and the `dist` output directory. The deployment is static: no
Vercel Functions, database, Blob store, Supabase account, or application secrets
are required. Use the deployed HTTPS URL on the host before generating invitations.
A QR generated at `localhost` points each phone at itself and cannot be used for a
physical-device check.

Browser automation does not establish physical Android/iOS compatibility or public
PeerJS Cloud availability. Use the [physical-device checklist](testing.md#physical-device-multiplayer)
to verify the deployed site on the intended Wi-Fi.
