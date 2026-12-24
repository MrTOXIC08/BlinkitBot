# BlinkitBot

Monitors hyper-local Blinkit inventory for single Hot Wheels die-cast cars across delivery addresses, alerts the collector on stock drops, and assists with carting and checkout.

## Language

### Classification

**Product Line**:
The retail category of a listing based on its edition (Mainline, Premium, or Excluded), independent of collector demand.
_Avoid_: Match tier, car type

**Mainline**:
An individual, named single-card Hot Wheels car in the baseline retail price tier (excluding multipacks, playsets, and blind assorted listings).
_Avoid_: Regular single, basic car

**Premium**:
An individual, named collector-grade single Hot Wheels car from a specialty series (such as Car Culture, Pop Culture, or Boulevard) priced above the Mainline tier.
_Avoid_: Special edition

**Watch Priority**:
The collector urgency assigned to a qualifying listing — Grail, Wishlist, or Standard — independent of its Product Line.
_Avoid_: Match tier, priority tier

**Grail**:
A top-priority casting rare enough to warrant the highest-urgency alert and priority purchasing.
_Avoid_: Super-exclusive, VIP car

**Wishlist**:
A specifically sought-after casting prioritized above general releases, below Grail.
_Avoid_: Target car, favorite

### Monitoring & Purchasing

**Pinned Listing**:
A specific Blinkit product page tracked directly by URL with its own Watch Priority, price cap, quantity cap, and opt-in Fast-Buy eligibility.
_Avoid_: Fast-buy URL, pinned URL, VIP link

**Location**:
A configured Blinkit delivery address mapped to a local dark store, tracked independently for stock and acting as a hard gate on whether carting is allowed.
_Avoid_: Dark store, zone, address slot

**Alert Threshold**:
The minimum Watch Priority required to trigger a stock notification (Grail, Wishlist, or Standard).
_Avoid_: Wishlist-only toggle, alert mode

**Cart Threshold**:
The minimum Watch Priority required to trigger automatic carting, managed independently of the Alert Threshold so widening alerts never widens purchasing.
_Avoid_: Auto-cart scope, cart mode

**Baseline**:
The initial inventory snapshot recorded on a Location's first successful check, establishing what was already on the shelf so initial stock does not trigger Stock Drops.
_Avoid_: Seed pass, initial sync

**Stock Drop**:
A confirmed transition of a listing into stock at a Location after its Baseline — either a newly listed item appearing or a confirmed out-of-stock item returning.
_Avoid_: Restock event, availability change

**Cart Cycle**:
A single batched purchasing pass for one Location — from adding prioritized Stock Drops up to the per-cart limits, through locking checkout for review, until manually resumed.
_Avoid_: Cart session, checkout session

**Daily Guardrail**:
A calendar-day ceiling on total carted spend and automated orders (resetting at midnight IST), enforced across Cart Cycles and restarts.
_Avoid_: Session budget, daily quota

**Fast-Buy**:
An opt-in expedited checkout flow restricted to qualifying Pinned Listings, which either pauses at payment or places a Cash-on-Delivery order only when the cart is otherwise empty and the payable total falls within an explicit fee ceiling.
_Avoid_: Auto-buy, instant checkout

