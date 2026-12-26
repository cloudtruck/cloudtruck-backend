# Changelog

> Format: `YYYY-MM-DD | <repo> | <file(s)> | <summary>`

### 2026-12-26 — Freight Tiger polling: location, ETA, close and cancel trip (branch feat/freighttiger-tracking)

#### Added
- `src/jobs/freighttigerSync.job.js`: every 5 minutes, closes the FT trip of delivered bookings, cancels it for cancelled ones, and polls location and ETA for the rest (polling runs first); emits `location:updated`. An FT position is not applied if the driver app reported for that booking in the last 10 minutes. Does nothing without `FREIGHTTIGER_API_TOKEN`; with it set, real FT trips are closed and cancelled automatically.
- `src/services/freighttiger.service.js`: `closeTrip` and `cancelTrip`.
- `src/models/booking.model.js`: `ftIntegration.closedAt`, `.eta`, `.lastPosition`.
- `server.js`: starts the job. `test/freighttiger.sync.spec.js`.

#### Changed
- `getTrips`: 10s timeout; FT's 422 "not found" returns an empty list, other 422s are errors.

#### Notes
- Untested against FT; close and cancel request shapes are from FT's Postman collection, and the close time is assumed to be UTC.

### 2026-12-23 — Freight Tiger Add Trip client (branch feat/freighttiger-add-trip)

#### Changed
- `src/services/freighttiger.service.js`: Add Trip sends the 10-digit driver phone and a cleaned vehicle number, omits empty fields and `gate_in`, falls back to city for the address, and treats a duplicate-trip reply for the same booking as success.
- `test/freighttiger.addTrip.spec.js`, `test/freighttiger.dispatch.spec.js`: payload normalisation, duplicate-trip handling and the real `driver-en-route` path.
- `package.json`: `npm test` blanks `FREIGHTTIGER_API_TOKEN` so tests can never reach Freight Tiger.
- Local only: Freight Tiger keys noted in `.env.example`, which git ignores (`.env.*`).

#### Fixed
- `src/services/booking.service.js`: the driver's phone is read from the linked User; it was never sent to Freight Tiger before.

### 2026-12-23 — PDFs print only a saved PAN, never one derived from GSTIN

#### Changed
- `src/services/pdf.service.js`: removed both `extractPan` helpers (GSTIN chars 3-12). Bill-to (consignor, consignee, customer) and the consignor/consignee copies of the loading memo print the saved PAN only; with none saved they render the same empty value as before (`''` on the invoice bill-to, `N/A` on the loading memo).
- `test/pdf.pan.spec.js`: GSTIN without a saved PAN prints no derived PAN; a saved PAN is printed.

### 2026-12-22 — Plain customer PAN field (no verification)

#### Added
- `PATCH /customers/my-pan` (customer role): save or remove (`''`) your PAN. `test/customer.panField.spec.js`.

#### Fixed
- `PATCH /customers/:id` dropped `pan`, so the admin PAN field said saved and changed nothing.

#### Changed
- Saving a GSTIN no longer fills the PAN (customers, suppliers, organization and its addresses). The apps offer an "Autofill PAN from GSTIN" button instead.

### 2026-12-19 — Truck catalog script

#### Added
- `src/scripts/set-truck-catalog.js`: sets 12 trucks in fixed order with new renders (Cloudinary), adds 40ft Trailer, 40ft Low Bed Trailer, 30 Ton, 18 MT, renames 22ft-odc to 32ft ODC, hides all other truck types. Dry run by default, `--apply` to write.

### 2026-12-19 — Customer accepts or declines a quote

#### Added
- `PATCH /bookings/:id/quote/accept` (customer role, own booking only): sets `quote.acceptedAt` on an open quote (created/under-review, priced); 409 if there is no open quote or it is already accepted. Notifies the staff member who quoted (`booking_quote_accepted`, push + in-app, best-effort). Acceptance is one atomic update matched on the exact quote that was loaded, so two simultaneous accepts yield one 200 and one 409, and an accept can never land on a quote revised in the meantime. A staff revision (`PATCH /:id/quote`) replaces `quote` and so clears the acceptance.
- `GET /bookings?quoteAccepted=true` (staff list; only `true` is accepted): accepted quotes still awaiting confirmation.
- `mapBooking` now returns `quoteStatus` (`null` | `'quoted'` | `'accepted'`) to every caller. The quote author and note stay staff-only.
- Decline reuses `POST /bookings/:id/cancel`, which already requires a reason of at least 5 characters.
- `src/models/booking.model.js`, `src/services/booking.service.js`, `src/controllers/booking.controller.js`, `src/routes/booking.routes.js`, `src/validators/booking.validator.js`, `test/quote.accept.spec.js`.

### 2026-12-19 — PAN and vehicle-number unique indexes, duplicate-key 409, strict test index setup

#### Fixed
- `src/models/supplier.model.js`, `src/models/vehicle.model.js`: the unique `panNumber` and `vehicleNumber` partial indexes used `$ne: null` (unsupported by MongoDB), so neither was ever created. Now `{ $type: 'string' }`, both scoped to `isDeleted: false` (vehicle previously had no `isDeleted` scope; the services already let a deleted vehicle's number be reused). The vehicle index is named `vehicleNumber_unique_live` because production already has a plain non-unique `vehicleNumber_1` (MongoDB rejects a same-named index with different options); that old index is now redundant and can be dropped. Checked on Atlas 2026-12-19: no duplicate live GSTINs, PANs or vehicle numbers.
- `src/services/supplier.service.js`: `createSupplier`/`updateSupplier` also reject an explicitly entered duplicate PAN with 409 `PAN already registered` (blank GSTIN/PAN are stored as null). A PAN derived from a GSTIN is caught by the unique index and mapped to the same 409. Note: PAN is auto-derived from GSTIN, so a second GSTIN of the same legal entity (other state) is now rejected as a duplicate PAN.
- `src/middlewares/errorHandler.middleware.js`: a MongoDB duplicate-key error (11000) now returns 409 `This record already exists` instead of 500 (field names are logged, not sent to clients).

#### Changed
- `test/setup.js`: `startTestDB` fails on any index-build error again (`Promise.all`); all models now build cleanly.
- `test/vehicle.verifyExternal.spec.js`: clears vehicles after each test (it reused one vehicle number).
- `test/uniqueIdentity.spec.js`: index creation, PAN create/update/derived/deleted cases, vehicle uniqueness and the 409 mapping.

### 2026-12-19 — Supplier GSTIN uniqueness (app-level check + working unique index)

#### Fixed
- `src/models/supplier.model.js`: the unique `gstin` partial index used `$ne: null`, which MongoDB rejects, so it was never created. It now uses `{ $type: 'string' }` with `isDeleted: false`. It builds on the next startup; if production already has duplicate live GSTINs the build fails (logged by mongoose) until they are cleaned up.

#### Added
- `src/services/supplier.service.js`: `createSupplier` (company) and `updateSupplier` reject a GSTIN already used by a live supplier with 409 `GSTIN already registered` (trimmed, uppercased, excluding the supplier itself on update). A concurrent create that slips past the check is mapped from the unique-index error to the same 409. An empty GSTIN on update is stored as null.
- `test/supplier.gstin.spec.js`.

#### Known, not fixed
- Same `$ne: null` defect on the unique `supplier.panNumber` index and `vehicle.vehicleNumber` index; neither has ever been created.

### 2026-12-17 — Customer `gst` index was never created

#### Fixed
- `src/models/customer.model.js`: the `gst` partial index used `{ $exists: true, $ne: null }`, which MongoDB rejects ("Expression not supported in partial index: $not"), so autoIndex silently never built it. It now uses `{ $type: 'string' }` (same intent: only customers with a GST). Non-unique, so no data conflicts. The index is built on the next deploy's startup.
- `test/customer.gstIndex.spec.js`: asserts `gst_1` exists after `Customer.init()`.

### 2026-12-17 — Test suite: wiredTiger storage engine and one shared in-memory Mongo

#### Fixed
- `test/setup.js`: the in-memory replica set now runs `wiredTiger`. The default `ephemeralForTest` engine segfaulted mongod on some reverse-cursor queries, which showed up as `MongoNetworkError: connection closed` and 10s hook timeouts. This was the flake.

#### Changed
- `test/setup.js`: one replica set is started once per mocha run (root `before`/`after`) instead of one per spec file. `stopTestDB` now empties every collection (indexes kept) rather than stopping mongod, and `startTestDB` waits for model index builds. Full `npm test`: about 42s, down from about 95s.

### 2026-12-17 — Customer and driver notifications on every booking status step

#### Added
- `src/services/booking.service.js`: customers are notified on each step from assigned to closed (en route, reached pickup, loaded, in transit, reached destination, unloading, delivered, POD received, closed, cancelled). The assigned driver is notified when a booking is assigned (including via `assignDriver` and `assignBidder`) and when it is cancelled.
- `test/booking.statusNotifications.spec.js`: every step notifies the customer; cancel notifies customer and driver; a failing notification keeps the status change; the customer cancel route also notifies the driver.

#### Changed
- `src/services/booking.service.js` `updateStatus`: the inline notification map is replaced by shared best-effort helpers. Status notifications now go out on `push` and `in-app` only; `sms` is no longer used for them.
- `test/booking.assignBidder.spec.js`: asserts the customer (and driver) notifications on assignment.

### 2026-12-17 — CRM quote sending and queue

#### Added
- `src/models/booking.model.js`, `src/services/booking.service.js`, `src/controllers/booking.controller.js`, `src/routes/booking.routes.js`, `src/validators/booking.validator.js`: staff can set or revise a quote for an early-stage booking; price and author/time/note are stored, audited, and customer notification is best-effort.
- `src/services/notification.service.js`: `booking_quoted` notifications use the payment category.
- `src/controllers/booking.controller.js`: `quote` (internal note, quoting staff) is only returned to staff on the booking detail and quote responses, never in the shared customer/driver mapping. The awaiting-quote filter only lists `created`/`under-review` bookings, the same statuses `setQuote` accepts.
- `test/quote.spec.js`: quote persistence, validation, access, notification failure, and awaiting-quote filtering coverage.

### 2026-12-16 — Same-city rate estimates return unpriced instead of 400

#### Changed
- `src/services/rateEstimate.service.js` `estimate()`: same pickup and drop city now returns 200 with `distanceKm`/`durationMinutes`/`distanceSource` null, `estimates: []` and every active truck type in `unpriced` (quoted by the team). Skips rate lookup and Directions, and never 404s when `truckType` is given (returns `estimates: []`, `unpriced: []`). Different-city behaviour unchanged. JSDoc updated.
- `test/rateEstimate.spec.js`: the same-city 400 test now asserts the 200 response and no Directions call; added a same-city single-truck-type test.

### 2026-12-15 — Google Maps server key, single REQUEST_DENIED warning, and truckType validation tests

#### Changed
- `src/services/location.service.js`: read `GOOGLE_MAPS_SERVER_KEY` at call time with fallback to `GOOGLE_MAPS_API_KEY` and existing Haversine fallback; log `REQUEST_DENIED` warning once via `warnDirectionsDeniedOnce()` (with `resetDirectionsWarning()` for tests).
- `README.md`: documented `GOOGLE_MAPS_SERVER_KEY` (IP/API-restricted for server-side calls).

#### Added
- `.env.example`: added environment variable template including `GOOGLE_MAPS_SERVER_KEY` (untracked due to `.gitignore` `.env.*`).
- `test/location.roadDistance.spec.js`: 6 Mocha tests covering Google Directions success (`google-directions` + `durationMinutes`), server-key preference/fallback, missing-key and HTTP-error Haversine fallbacks, and single-warning `REQUEST_DENIED`.
- `test/booking.truckType.spec.js`: 4 Mocha tests confirming `createBookingSchema` rejects missing, empty, and null `truckType`.

### 2026-12-15 — route-first booking: unpriced truck types, specs, city coordinates

#### Added
- `src/scripts/seed-truck-specs.js` and `npm run seed:truck-specs`: sets `metadata.capacityKg`, `metadata.lengthFt`, `metadata.bodyType` on truck-type rows by key (dotted `$set`, other metadata kept, idempotent). Values are standard figures pending ops confirmation. Not run.
- `GET /rate-estimates` response: `unpriced` array of active truck types with no quotable rate (`truckType`, `displayName`, `imageUrl`, `capacityKg`, `lengthFt`, `bodyType`, `displayOrder`). Empty when `truckType` is given.
- Tests: `test/city.search.spec.js`, `test/truckSpecs.seed.spec.js`, and new cases in `test/rateEstimate.spec.js`.

#### Changed
- `src/services/rateEstimate.service.js`: each `estimates[]` entry also carries `imageUrl`, `capacityKg`, `lengthFt`, `bodyType`, `displayOrder` (null when unset). Existing fields unchanged.
- `src/utils/cityIndex.js` `list()` and `GET /cities`, `GET /cities/search`: entries now include `lat` and `lng` (null when unknown).

#### Changed
- `src/middlewares/requirePermission.js`: `requirePermission`, `requireAnyPermission`, `requireAllPermissions` no longer let `internal` through. Internal users are checked like staff.
- `src/middlewares/requireFieldPermission.js`: `requireFieldPermission` and `requireAnyFieldPermission` check `internal` against granted field permissions, like staff.
- `src/middlewares/requireDeleteApproval.js`: `internal` deletes go through the staff approval flow. Super-admin still deletes directly.
- `src/services/booking.service.js`: `assignDriver` ad-hoc admin path is super-admin only.

#### Left at staff parity (not changed)
- Ownership checks (`checkOwnership`, `checkSelfAccess`, `checkOwnershipOrAdmin`), document privileged roles, and tracking/chat/support socket checks grant `staff` and `internal` the same bypass. No route mounts the three ownership middlewares. Removing the staff bypass is Phase 3 (C6-C12).

#### Added
- `test/internal.bypass.spec.js`, `test/internal.field.spec.js`, `test/internal.deleteApproval.spec.js`, `test/internal.ownership.spec.js`, `test/internal.docBooking.spec.js`.

Backend suite: 204 passing. Not committed. Production backfill of internal users (Staff record and role template) has NOT run; deploy only after it does.

### 2026-12-07 — RBAC follow-up: supplier block rule and template read

#### Changed
- `src/services/auth.service.js`: supplier accounts join `staff`, `internal`, and `super-admin` as protected targets for block and unblock. Only super-admin may block or unblock them. Staff with `staff.manage` still block customers and drivers. This does not cover `/suppliers/:id/blacklist`, which is a separate route (H26).

#### Added
- `test/rbac.adminGates.spec.js`: supplier block denied to staff, allowed to super-admin.

Backend suite: 184 passing.

### 2026-12-07 — RBAC follow-up: role-template read restored for staff.manage holders

#### Changed
- `src/routes/roleTemplate.routes.js`: `GET /role-templates` and `GET /role-templates/:id` require `staff.manage` again (the Add and Edit Employee dropdowns need them). Create, update, and delete stay super-admin only.

#### Added
- `test/rbac.adminGates.spec.js`: staff with `staff.manage` may list templates; staff without it get 403 on list and get-by-id.

Backend suite: 182 passing.

### 2026-12-07 — RBAC Phase 2: driver payouts and wallet credits are permission-gated (C4)

#### Fixed
- `src/routes/wallet.routes.js`: payout approve and reject require `payout.approve`. Payout queues (`GET /payouts/pending`, `GET /payouts/all`) require `payout.approve`. Driver wallet credit requires `wallet.credit`, and the driver wallet view (`GET /drivers/:driverId`) requires `wallet.credit`. Role-name checks are removed from these routes. Driver self-service routes are unchanged.

#### Added
- `src/scripts/seed-permissions.js`: `payout.approve` (resource `payout`, action `approve`) and `wallet.credit` (resource `wallet`, action `credit`).
- `src/scripts/seed-role-templates.js`: both keys added to the Finance Manager template.
- `test/wallet.permissions.spec.js`: 8 cases (denials for staff without the key, permission-holder not denied, customer denied, queue and wallet view gated).

Backend suite: 181 passing.

### 2026-12-07 — RBAC Phase 0–1: shared booking access helper and super-admin admin gates

#### Fixed
- `src/routes/auth.routes.js`, `src/validators/auth.validator.js`, `src/services/auth.service.js`: staff registration (`POST /auth/register/staff`) is super-admin only. Creating a `super-admin` account through the API is rejected (400); only `staff` and `internal` are accepted.
- `src/routes/roleTemplate.routes.js`: all role-template routes require the `super-admin` role. `staff.manage` no longer grants template create, edit, or delete (categories list unchanged).
- `src/routes/auth.routes.js`, `src/services/auth.service.js`, `src/controllers/auth.controller.js`: block and unblock require `staff.manage` and enforce a target-role check. Only super-admin may block or unblock a `staff`, `internal`, or `super-admin` account. Staff with `staff.manage` may block customer and driver accounts. Supplier targets are not yet decided and are currently allowed.
- `src/routes/organization.routes.js`: company address create, update, delete, and set-primary are super-admin only. Listing remains open to authenticated users.

#### Changed
- `src/utils/bookingAccess.js` (new): single `assertBookingAccess(booking, userId)` ownership helper. `src/services/document.service.js` delegates to it; its privileged-role bypass is unchanged.

#### Added
- `test/bookingAccess.spec.js`: unit tests for the ownership helper.
- `test/document.bookingAccess.spec.js`: characterization of LR access (non-owner 403, owner and staff not 403). Pins behavior before Phase 3 changes it.
- `test/rbac.adminGates.spec.js`: 16 cases for C1, C2, C3, C5 (denials and super-admin positives, including PATCH/DELETE on templates and unblock).

Backend suite: 173 passing.

### 2026-12-07 — Public market-rate city filters use exact matching

#### Fixed
- `src/services/marketRate.service.js`: `fromCity`/`toCity` in `getMarketRates` and `getPriceTrends` were passed to `new RegExp` unescaped. `GET /market-rates?fromCity=(` returned 500, arbitrary regex input was accepted, and "Mumbai" matched "Navi Mumbai". Input is now regex-escaped and anchored as a case-insensitive exact match. No in-repo consumer relied on partial matching; the RN Rates screen uses picker values from `/market-rates/cities`.

#### Added
- `test/marketRate.spec.js`: 3 cases covering regex metacharacters, exact case-insensitive matching, and `/trends`. Backend suite: 144 passing.

### 2026-11-16 — Fix driver self-delete AuditLog validation error

#### Fixed
- `src/models/auditLog.model.js`: add `DELETE_OWN_ACCOUNT` to the `action` enum. Driver self-delete (`DriverService.deleteMyAccount`) failed with "AuditLog validation failed: action `DELETE_OWN_ACCOUNT` is not a valid enum value". The audit write runs last, so the account was already soft-deleted when the user saw the error.

#### Added
- `test/auditLog.model.spec.js`: schema validation tests for the new action and for rejecting unknown actions.

### 2026-11-16 — KYC gate on express interest

#### Changed
- `src/services/booking.service.js` `expressInterest`: unverified individual drivers with pending/rejected KYC or account info get 403 `KYC_REQUIRED` ("Please complete your KYC from the Profile page…"). Submitted-but-unverified drivers get 403 `KYC_UNDER_REVIEW`. Unverified employee drivers keep the original "must be verified by an admin" message. A missing driver now returns 404. Supports moving KYC out of driver signup.

#### Added
- `test/booking.expressInterest.kyc.spec.js`: tests for the KYC gate.

2026-03-28 | cloudtruck-backend | src/models/organizationSettings.model.js | Add addressSubSchema subdocument and addresses array field to OrganizationSettings
2026-03-28 | cloudtruck-backend | src/models/branch.model.js | Add trafficCoordinator field (ObjectId ref Staff) to Branch schema
2026-03-28 | cloudtruck-backend | src/controllers/organization.controller.js | Add getAddresses, addAddress, updateAddress, deleteAddress, setPrimaryAddress controller methods
2026-03-28 | cloudtruck-backend | src/routes/organization.routes.js | Add address CRUD routes under /organization/addresses

2026-03-20 | cloudtruck-backend | src/services/auth.service.js | Remove supplier OTP block: allow role='supplier' to login via OTP (accounts are admin-created, phone exists in DB)
2026-03-20 | cloudtruck-backend | src/routes/document.routes.js | Add 'supplier' to checkRole on POD/LR/loading-images routes so suppliers can upload trip documents
2026-03-20 | cloudtruck-backend | src/controllers/supplierPayment.controller.js, src/routes/supplierPayment.routes.js | Supplier self-service payments: auto-resolve supplierId from JWT when role=supplier; open GET / to isStaffOrSupplier middleware
2026-03-20 | cloudtruck-backend | src/services/document.service.js | Add supplier ownership guard in uploadLR and uploadPOD: supplier can only upload docs for bookings assigned to their company
2026-03-20 | cloudTruckTrucker | src/hooks/usePersona.js | Add usePersona hook: single source of truth for isIndividualDriver/isEmployee/isSupplier + capability flags (canFindLoad, canUseWallet, hasFleetAccess, tripsEndpoint, profileEndpoint)
2026-03-20 | cloudTruckTrucker | src/redux/reducer/user.js | Add personaReady flag + setPersonaReady action to signal persona fetch is complete
2026-03-20 | cloudTruckTrucker | src/screens/Auth/RoleSelectScreen.js | New screen: role selector card UI (Driver / Fleet Owner) shown before Login
2026-03-20 | cloudTruckTrucker | src/screens/Auth/Login.js | Accept selectedRole param from RoleSelectScreen; send role in OTP verify; persona-aware post-login routing (supplier→onboarding/Tab, employee→Tab, driver→KYC flow)
2026-03-20 | cloudTruckTrucker | src/screens/Auth/SupplierOnboardingScreen.js | New screen: supplier onboarding form (company name + GSTIN), PATCH /suppliers/my-profile, dispatches setPersonaReady on success
2026-03-20 | cloudTruckTrucker | src/screens/Splash/SplashScreen.js | resumeSession: persona-aware session resume — fetch supplier or driver profile based on cached role, dispatch setPersonaReady, route accordingly
2026-03-20 | cloudTruckTrucker | src/config/urls.js | Add 6 supplier API URLs: MY_SUPPLIER_PROFILE, MY_SUPPLIER_BOOKINGS, MY_SUPPLIER_DASHBOARD, MY_FLEET_DRIVERS, MY_FLEET_VEHICLES, MY_SUPPLIER_PAYMENTS
2026-03-20 | cloudTruckTrucker | src/screens/Home/HomeDashBoard.js | Persona-conditional dashboard: hide wallet/findLoad for employees, show fleet overview for suppliers, show employee affiliation card, filter service cards by persona
2026-03-20 | cloudTruckTrucker | src/screens/Trips/Trips.js | Use MY_SUPPLIER_BOOKINGS endpoint for suppliers; normalize response items vs trips; add driverName/vehicleNumber to trip map
2026-03-20 | cloudTruckTrucker | src/screens/UploadLR/UploadLR.js | Persona-conditional fetch: suppliers use MY_SUPPLIER_BOOKINGS, drivers use DRIVER_BOOKINGS; normalize response shape
2026-03-20 | cloudTruckTrucker | src/screens/Trips/PODTripDetail.js | Persona-conditional fetch: same as UploadLR — suppliers get fleet-wide bookings
2026-03-20 | cloudTruckTrucker | src/screens/Supplier/SupplierProfileScreen.js | New screen: supplier company profile (name/status/GSTIN, fleet stats, bank details masked, performance stats)
2026-03-20 | cloudTruckTrucker | src/screens/Supplier/SupplierFleetScreen.js | New screen: fleet management with Drivers/Vehicles tabs
2026-03-20 | cloudTruckTrucker | src/screens/Supplier/SupplierPayoutsScreen.js | New screen: supplier payouts with pending/approved/paid tabs
2026-03-20 | cloudTruckTrucker | src/components/common/RestrictedScreen.js | New component: lock icon + "Feature Restricted" message shown to employees for gated features
2026-03-20 | cloudTruckTrucker | src/screens/FindLoad/FindLoad.js | Gate with canFindLoad: employees see RestrictedScreen instead of load listing
2026-03-20 | cloudTruckTrucker | src/screens/Profile/WalletScreen.js | Gate with canUseWallet: employees see RestrictedScreen for wallet
2026-03-20 | cloudTruckTrucker | src/screens/Profile/AdvanceScreen.js | Gate with canUseWallet: employees see RestrictedScreen for advance requests
2026-03-20 | cloudTruckTrucker | src/routes/StackNavigation/route.js | Register 5 new screens: RoleSelectScreen, SupplierOnboardingScreen, SupplierProfileScreen, SupplierFleetScreen, SupplierPayoutsScreen
2026-03-20 | cloudtruck-admin | src/app/(dashboard)/indents/page.tsx | Add Suppliers tab to MatchedTrucksModal: shows supplier name/contact/city + linked driver/vehicle/supplierPrice data with call+assign actions; add Suppliers button in row truck-count cell; fix broken state setter names (setIndentTypeEditId→setLoadTypeEditId, setSavingIndentType→setSavingLoadType)
2026-03-20 | cloudtruck-backend | src/scripts/seed-transactional.js | Fix 3 bugs: (1) vehicle null on bookings caused by ...d spread overwriting vehicle Mongoose doc — destructure vehicle def before spread; (2) invalid phone numbers from SEED_TAG.slice(-4) — use fixed PHONE_PREFIX='9100'; (3) createdByStaff missing — add to base() helper; idempotent cleanup now hard-deletes by KNOWN_VEHICLE_NUMBERS/KNOWN_LICENSE_NUMBERS
2026-03-20 | cloudtruck-backend | src/services/booking.service.js | Fix getBookings: populate driver.user.phone and flatten to driver.phone for frontend; fix createdByStaff enrichment to always run regardless of userIds
2026-03-20 | cloudtruck-backend | src/scripts/seed-transactional.js | Add comprehensive transactional seed script: 4 customers, 4 staff, 5 drivers+vehicles (all verified), 20 bookings covering all status tabs (created, under-review, assigned, driver-en-route, reached-pickup, loaded, in-transit, reached-destination, delivered, pod-received, closed, cancelled); all 3 bookingTypes; new Digitify fields (customerPrice, supplierPrice, laneCode, loadType, trafficController, supplier); LR/POD details; idempotent --clean flag
2026-03-20 | cloudtruck-backend | package.json | Add seed:transactional and seed:demo:clean npm scripts
2026-03-20 | cloudtruck-backend | src/scripts/clear-data.js | Add clear-data script that drops all transactional + entity collections while preserving users, organizationSettings, refreshTokens
2026-03-20 | cloudtruck-backend | src/scripts/seed-fresh.js | Add comprehensive fresh seed script seeding permissions (63), role templates (13), master data (85 items across 9 categories), market rates (30 routes), branches (5), and primary company bank account
2026-03-20 | cloudtruck-backend | package.json | Add clear-data and seed:fresh npm scripts
2026-03-20 | cloudtruck-backend | src/controllers/supplier.controller.js | Fix CRITICAL: getMyProfile and updateMyProfile used req.user._id (User._id) with getSupplierById() which expects Supplier._id → always 404; fix by using Supplier.findOne({ user: req.user._id }) directly
2026-03-20 | cloudTruckTrucker | src/screens/Auth/SupplierOnboardingScreen.js | Fix HIGH: was using apiPost but backend route is PATCH /suppliers/my-profile; changed to apiPatch
2026-03-20 | cloudTruckTrucker | src/screens/Splash/Splash1.js | Fix HIGH: final onboarding slide and skip both navigated to 'Login', bypassing RoleSelectScreen; now navigate to 'RoleSelectScreen'
2026-03-20 | cloudTruckTrucker | src/screens/Splash/SplashScreen.js | Fix MEDIUM: supplier resume was dispatching Supplier doc to Redux (missing role field); now always dispatches cachedUser (User object); also removed verificationStatus=pending routing condition that re-sent verified suppliers to onboarding
2026-03-20 | cloudTruckTrucker | src/screens/Auth/Login.js | Fix MEDIUM: removed verificationStatus=pending condition from supplier routing check — verified suppliers were re-routed to onboarding on every login
2026-03-20 | cloudTruckTrucker | src/screens/Profile/Profile.js | Fix HIGH: make Profile screen fully persona-aware; fetchProfile branches on isSupplier (MY_SUPPLIER_PROFILE vs MY_PROFILE); financialItems 3-way conditional (supplier/employee/driver); accountMenuItems 3-way conditional; header badge shows supplier verification status instead of driver KYC badges
2026-03-20 | cloudTruckTrucker | src/routes/TabNavigation/TabNavigation.js | Fix MEDIUM: gate TabNavigation with personaReady flag — shows ActivityIndicator until persona is resolved, preventing persona-dependent UI from rendering with stale data
2026-03-20 | cloudTruckTrucker | src/screens/FindLoad/FindLoad.js | Fix LOW: add canFindLoad guard inside fetchLoads useEffect so API is never called for employees (previously only blocked at render, not at fetch)
2026-03-20 | cloudTruckTrucker | src/screens/Supplier/SupplierFleetScreen.js, src/screens/Supplier/SupplierPayoutsScreen.js | Fix LOW: remove unused FONTS_FAMILY import from both supplier screens

### 2026-11-30 — One phone number can hold multiple roles: identity is now (phone, role)

#### Added
- `src/utils/phone.js`: single `normalizePhone` used by login, OTP and the User model (bare 10-digit numbers get `91`).
- `src/scripts/migrate-user-phone-role-index.js`, `npm run migrate:user-phone-role-index`, `MIGRATION-USER-PHONE-ROLE-INDEX.md`: dry-run by default, `--apply` refuses while duplicate (phone, role) or (email, role) groups exist, tolerates missing old indexes.
- `src/middlewares/rateLimiter.middleware.js`: `otpLimiter` (send/resend, default 3/hour) and `otpVerifyLimiter` (verify, default 5/15 min), keyed on the normalized phone; overridable via `OTP_SEND_LIMIT`, `OTP_SEND_WINDOW_MS`, `OTP_VERIFY_LIMIT`, `OTP_VERIFY_WINDOW_MS`. Now mounted on `/auth/otp/*`.
- Tests: `user.phoneRole`, `auth.mobileLogin.dualRole`, `phone.util`, `customer/driver/supplier.dualRole`, `otp.rateLimit`, `auth.loginMobile.removed`, `user.emptyPhone` specs.

#### Changed
- `src/models/user.model.js`: unique indexes are now `{phone, role}` and `{email, role}` (partial: string value, `isDeleted: false`); `findByPhone(phone, role)` requires a role; an empty/blank phone is stored as no phone.
- `src/services/auth.service.js`: `mobileLogin` looks up `{phone, role}`; the "already registered with a different role" 403 is removed; FCM token is cleared on the same phone's other-role user at login; duplicate create returns 409.
- `src/services/{customer,driver,supplier}.service.js`: duplicate checks scoped to the role; the supplier fleet driver-by-phone lookup only matches `role: 'driver'`; E11000 maps to 409. Duplicate driver creation and an existing customer profile now return 409 instead of 400.
- `src/services/otp.service.js`: `formatPhoneNumber` uses the shared normalizer; numbers that are not 10 digits no longer get a forced `+91`.

#### Fixed
- The old index filter used `$ne: null`, which MongoDB rejects in partial indexes, so the old unique phone index was never built; replaced with `$type: 'string'`.
- Supplier fleet lookup could attach a Driver profile to a customer's User.

#### Removed
- `POST /auth/login/mobile` (no OTP), its controller handler and `mobileLoginSchema`.

#### Data (dev database, 2026-11-30)
- Soft-deleted 11 duplicate test-driver users, cleared the empty phone on 3 staff users and the phone on one super-admin; applied the migration (dropped non-unique `email_1`).

### 2026-11-30 — OTP error contract (400 for wrong OTP, specific 429 messages)

#### Changed
- `src/middlewares/rateLimiter.middleware.js`: `otpLimiter` and `otpVerifyLimiter` use their own handler throwing `ApiError(429)` with an OTP-specific message plus " Try again in N minute(s)." from `req.rateLimit.resetTime`. Keys, env vars and exports unchanged; other limiters keep the generic handler.

#### Fixed
- `src/controllers/auth.controller.js`: `verifyOTP` returns 400 (was 401) for a wrong/expired OTP, so apps and the website no longer treat it as an expired session.
- Removed `verifyOTP` console.logs that printed the phone, OTP and MSG91 result.
- Added `test/otp.errorContract.spec.js`.

### 2026-11-30 — Limit the 1234 OTP bypass to development

#### Changed
- `src/services/otp.service.js`: the fixed-OTP (`1234`) bypass in verify and the fake "OTP sent (Dev Fallback)" in send are gated by a single `isDevBypassEnabled()` that is true only when `NODE_ENV === 'development'`. Before, a missing `MSG91_AUTH_KEY` also enabled it in any environment. Outside development a failing or unconfigured MSG91 now fails (send throws, verify returns `success: false`).

#### Added
- `test/otp.devBypass.spec.js`: 11 tests (production, test, staging and unset NODE_ENV never accept `1234` or fake a send; development still does; a real MSG91-confirmed OTP still works).

### 2026-11-30 — Authorization header takes precedence over the accessToken cookie

#### Fixed
- `src/middlewares/auth.middleware.js`: `verifyJWT` and `optionalAuth` used `req.cookies.accessToken || Authorization`, so the role-agnostic cookie set by one web app (for example a customer OTP login) overrode the Bearer token another web app on the same API host (for example the admin dashboard) was sending. A new `getAccessToken(req)` prefers the `Authorization` header and falls back to the cookie only when no header is sent. A present-but-invalid Bearer token is rejected (401) and does not fall back to the cookie.

#### Added
- `test/auth.tokenPrecedence.spec.js`: header beats cookie; cookie-only and header-only still work; an invalid header does not fall back to the cookie; `optionalAuth` has the same precedence.

### 2026-12-01 — Role-scoped refresh cookies

#### Added
- `src/utils/authCookies.js`: `cookieScopeForRole`, `refreshCookieName`, `setAuthCookies`, `clearAuthCookies`. Scopes: customer, driver, supplier, staff (staff = staff/internal/super-admin).
- `test/auth.cookieScope.spec.js`: 9 tests (scoped cookies at login, cross-scope refresh is impossible, body token ignored when scope is sent, legacy flow without scope still works, logout clears both cookies, invalid scope returns 400).

#### Changed
- `src/controllers/auth.controller.js`: OTP verify, staff login and refresh set `refreshToken_<scope>` (httpOnly, `SameSite=Lax`, secure in production) and clear the legacy shared `refreshToken` cookie; `POST /auth/refresh-token` accepts an optional body `scope` and, when present, reads only that scope's cookie. Logout and logout-all clear the scoped and legacy cookies. The `accessToken` cookie is unchanged.
- `src/validators/auth.validator.js`: `refreshTokenSchema` accepts an optional `scope`.

#### Why
www.cloudtruck.in, crm.cloudtruck.in and server.cloudtruck.in share one site, so the web apps shared one refresh cookie: a customer login overwrote the admin's refresh cookie and the admin's silent refresh then returned the customer's tokens (and vice versa).

#### Deploy note
Deploy the backend first, then the web apps. Browser sessions that exist at deploy time only hold the legacy cookie, so each web app asks the user to log in once.

### 2026-12-02 — Return full bank account number on the owner's own supplier profile

#### Changed
- `src/controllers/supplier.controller.js`: `mapSupplier(s, { includeFullAccountNumber })` — account number stays masked (`****1234`) by default; `GET /suppliers/my-profile` (supplier role only) now selects `bankDetails.accountNumber` (was `select: false`, so it came back `null`) and returns it unmasked so the app can pre-fill the edit form and mask it for display. All other endpoints (admin lists, update responses, bank-account CRUD) remain masked.

#### Added
- `test/supplier.mapSupplier.spec.js`: masking default, `array.map` safety, owner opt-in, null handling.

### 2026-12-02 — Owners can view loads and send interest; fix actorType bug

#### Added
- `src/routes/booking.routes.js`: `supplier` role allowed on `GET /bookings/available-loads` and `POST /bookings/:id/express-interest`.
- `src/controllers/booking.controller.js`: `getAvailableLoads` resolves the caller's supplier (role `supplier`) and sets `alreadyInterested` / `myOfferedPrice` from the supplier's own interest entry; owners see all open loads (no fleet pre-filter).
- `test/booking.interest.supplier.spec.js`: 6 tests (driver KYC gate reachable, supplier pending/verified/no-vehicle/no-profile, listing).

#### Fixed
- `expressInterest` controller passed `offeredPrice` in the `actorType` slot of `BookingService.expressInterest(bookingId, actorId, actorType, offeredPrice)`, so every driver call failed with "Invalid actorType". It now passes `'driver'` / `'supplier'` explicitly; role `supplier` bids as the supplier.

#### Changed
- `src/services/booking.service.js`: unverified-supplier message is now "Your company must be verified by an admin before you can express interest". Verification still gates sending interest, not viewing loads.

### 2026-12-07 — Express interest without KYC or vehicle



#### Changed

- `src/services/booking.service.js` `expressInterest`: drivers and fleet owners (suppliers) can express interest without KYC, driver/supplier verification or a verified matching vehicle. Employee drivers still get 403; 404, closed-load 400 and 409 dedup are unchanged. Staff verify KYC and vehicle details at assignment.

- `test/booking.expressInterest.kyc.spec.js`, `test/booking.interest.supplier.spec.js`: rewritten to expect interest to be recorded for pending, submitted, rejected and unverified profiles; employee 403 and dedup 409 still covered.

### 2026-12-07 — Employee drivers can express interest



#### Changed

- `src/services/booking.service.js` `expressInterest`: employee drivers are no longer rejected with 403; they get the same behaviour as individual drivers.

- `test/booking.expressInterest.kyc.spec.js`: employee case now expects interest to be recorded.

### 2026-12-07 — CRM Bidding tab shows bidder details

#### Added

- `test/booking.interest.crm.spec.js`: staff sees bidder name, phone and offered price; driver callers get `null` name/phone.

#### Changed

- `src/services/booking.service.js` `getBookingById`: for `staff`, `internal` and `super-admin`, populates `interestedDrivers.driver` (name, user phone) and `interestedDrivers.supplier` (display name, phone). Other roles unchanged.
- `src/controllers/booking.controller.js` `mapBooking`: `interestedDrivers` entries now return `driver` and `supplier` as ID strings plus `name`, `phone`, `offeredPrice`, `submittedAt`. Supplier entries previously returned the subdocument under `driver`; they now return `driver: null`.

#### Fixed

- CRM Bidding tab rendered dashes for bidder name and supplier price because the interest refs were never populated and the table read fields that did not exist.

### 2026-12-07 — Bidder phone click-to-call

#### Changed

- Bidding tab (indents, lrs, invoices): bidder phone is a `tel:` link.

### 2026-12-07 — Supplier fleet trucks are market (attached), not Cloudtruck own

#### Fixed

- `src/services/supplier.service.js` `createFleetVehicle`: sets `ownershipType: 'attached'`. Previously the schema default `'own'` applied, so supplier trucks appeared in the CRM Own tab. Existing supplier trucks stored as `'own'` are not migrated by this change.

#### Added

- `test/supplier.fleetOwnership.spec.js`: supplier fleet truck is stored as `attached` with the supplier as owner.

### 2026-12-07 — Driver-added trucks are market (attached), not Cloudtruck own

#### Fixed

- `src/services/vehicle.service.js` `addDriverTruck`: sets `ownershipType: 'attached'`. Previously the schema default `'own'` applied, so driver-added trucks appeared in the CRM Own tab. Existing driver-added trucks stored as `'own'` are not migrated by this change.

#### Added

- `test/driver.addTruckOwnership.spec.js`: driver-added truck is stored as `attached` with the driver as owner.

### 2026-12-08 — RBAC Phase 3: ownership on records (C8–C12)

#### Fixed

- C8 `GET /bookings`: `src/services/booking.service.js` `getBookingsForRequester`. Customer, driver, and supplier lists are scoped to their own records. Client-supplied `customerId`/`driverId` cannot widen the scope. Staff and super-admin keep the unscoped list. `getBookings` gains a `supplierEntityId` filter.
- C9 `POST /bookings/:id/cancel`: `cancelBooking(bookingId, user, reason)` allows the owning customer, super-admin, or staff/internal with `booking.cancel`. Other roles get 403.
- C10 `PATCH /drivers/:id`: `src/services/driver.service.js` `updateDriver` takes the requester. A driver may update only their own profile and may not change `bankDetails`. Staff or internal changing `bankDetails` need `driver.update` (super-admin bypasses).
- C11 `GET /documents/:entityType/:entityId` (and `/documents/booking/:id`): `DocumentService.getDocumentsForRequester`. Booking entities follow the booking participant rule. Driver and customer entities must be the requester's own profile. Other kinds need staff `document.read`. The `driver` role is removed from the booking-document bypass list, which previously let any driver read any booking's documents.
- C12 `GET /payments/:id/invoice`: moved behind `verifyJWT`. `PaymentService.assertCanDownloadInvoice` allows the owning customer, super-admin, or staff/internal with `payment.read`. The PhonePe callback stays public.

#### Changed

- `src/utils/bookingAccess.js`: `assertBookingAccess(user, booking)` replaces `(booking, userId)`. Ownership covers the customer, the assigned driver, and the owning supplier. Staff roles are gated by their callers.
- `src/utils/staffPermissions.js` (new): `staffHasPermission(userId, resource, action)` for service-level permission checks. `requirePermission` keeps its own lookup for now.
- `src/services/document.service.js`: booking-document access uses the new helper. Staff and internal need `document.read`.

#### Added

- `test/bookingAccess.spec.js`: rewritten for the `(user, booking)` form, with driver, supplier, and staff cases.
- `test/staffPermissions.spec.js`: helper unit tests.
- `test/booking.listScope.spec.js` (C8), `test/booking.cancelAccess.spec.js` (C9), `test/document.entityAccess.spec.js` (C11), `test/driver.ownership.spec.js` (C10), `test/payment.invoice.access.spec.js` (C12).

#### Test fixture changes

- `test/setup.js`: test staff now hold `document.read`.
- `test/internal.docBooking.spec.js`: the parity test gives internal a Staff record with `document.read`. Internal no longer bypasses document checks, so a bare internal user is denied.

### 2026-12-08 — Booking visibility: open indents, company and individual supplier trips

#### Changed

- `src/utils/bookingAccess.js`: supplier trip access covers the company's own bookings and trips of drivers whose `supplierOwner` is that company. An individual supplier (a driver with a Supplier record) sees its own trips and trips booked to its supplier record. New `assertBookingReadable`: open indents (no driver assigned) are readable by every driver and supplier, and staff roles pass.
- `src/services/booking.service.js`: `GET /bookings` list. Drivers see open indents and their own trips. Suppliers see open indents, their supplier-entity trips, and their employees' trips. Client filters narrow the list and cannot widen it. `getBookingById` uses `assertBookingReadable`, replacing the customer and driver checks. Suppliers were previously able to open any booking.
- `src/middlewares/requirePermission.js`: suppliers get implicit `booking.read`. Role `internal` goes through the staff permission branch.
- `src/routes/booking.routes.js`: `GET /bookings` requires `booking.read` for every role.
- `src/scripts/seed-role-templates.js`: `booking.read` added to General Manager and System Administrator. The other templates already had it. Exports `roleTemplates`, and the seed runs only when the file is executed directly.

#### Added

- `test/booking.indentVisibility.spec.js`: list and detail visibility for employee drivers, company suppliers, other companies, individual suppliers, and customers.
- `test/booking.listPermission.spec.js`: `booking.read` gate for staff, internal, supplier, and customer, plus a template check.

#### Changed tests

- `test/booking.listScope.spec.js`: assertions updated for open indents being visible to drivers and suppliers, and for `driverId` narrowing instead of replacing scope.

### 2026-12-08 — RBAC Phase 4: tracking access, staff detail, company truck trips

#### Fixed

- C6 tracking HTTP (`src/services/tracking.service.js`, `src/controllers/tracking.controller.js`): history, last-location, url, distance, statistics, route, planned-route, and summary require `canViewTracking` (participant, super-admin, or staff/internal with `tracking.read`). Unrelated customers and drivers get 403.
- C7 location write (HTTP): `POST /tracking/:bookingId/location` only accepted from the driver assigned to the booking.
- C7 tracking socket (`src/sockets/tracking.socket.js`): `location:update` and `driver:join` only from the assigned driver. `watcher:join` and `location:request` use `canViewTracking`. Staff and super-admin can no longer send `location:update`.
- `GET /bookings/:id` (`src/utils/bookingAccess.js` `assertBookingReadable`): staff and internal need `booking.read`.
- Company truck trips: supplier access also covers trips that use a vehicle whose `supplierOwner` is the company.

#### Changed

- `src/utils/bookingAccess.js`: adds `isBookingParticipant`, `isAssignedDriver`, and `canViewTracking`.
- `src/middlewares/requirePermission.js`: the staff and internal branch uses `staffHasPermission`. A user with no Staff record gets 403 "Missing permission", not "Staff record not found".

#### Added

- `test/tracking.access.spec.js`: HTTP tracking access and assigned-driver location write.
- `test/tracking.socket.access.spec.js`: socket tracking access.
- `test/booking.staffAndTruckAccess.spec.js`: staff detail permission and company truck trips.

#### Changed tests

- `test/tracking.socket.spec.js`: the booking's customer is now a real Customer profile (it had been set to a User id, which the check never should have matched).
- `test/booking.interest.crm.spec.js`: the staff CRM fixture gets `booking.read`.
- `test/booking.listPermission.spec.js`: the no-Staff-record case expects the missing-permission message.

### 2026-12-08 — RBAC gap closure: document access by id and supplier documents

#### Fixed

- `GET /documents/:id` (`DocumentService.getDocumentForRequester`): access follows the document's owner, the same rule as the entity route. Before this, any logged-in user could fetch any document by id. A document with no owner is readable only by staff with `document.read`.
- Supplier document reads: suppliers can read documents of open indents (no driver assigned), as approved. Company owners already read documents of their employees' trips and trips using their trucks. The read routes now include `supplier`: generic entity read, booking POD, LR, loading memo, and e-way bill.
- Entity route: an invalid booking id returns 403, not 404, so it does not reveal whether a booking id exists.

#### Verified, no change

- `location:update` is sent only by the driver app's trip screen (`TripTrackingScreen.js`). The admin app does not send it, so staff are not blocked from any existing flow.

#### Added

- `test/document.supplierAndById.spec.js`: document-by-id owner rule, company trip reads, cross-company denial, open-indent supplier reads.

### 2026-12-08 — RBAC review follow-ups: JSDoc and decision record

#### Changed

- `src/services/booking.service.js`: fixed stacked JSDoc. `getBookings` documents itself (no access check; use `getBookingsForRequester` for requests). The duplicate block above it is removed.
- `DECISIONS.md` (repo root): ADR-204 records the RBAC ownership rules for this branch, including the open driver question for open-indent documents.

#### Verified, no change

- The removed unauthenticated `GET /payments/:id/invoice` has no callers in the apps. The admin app uses the authenticated `/payments/:id/invoice`, which remains.
- `DocumentService.getDocumentsByEntity` is still called internally by the POD/LR path, which is trusted.

### 2026-12-08 — Awarded indents are not open to other companies

#### Fixed

- An indent awarded to a company (`supplierEntity` set) with no driver was treated as open. Other companies could see its detail, its documents, and its place in the list. It is now visible only to the awarded company, and to that company's employee drivers and individual supplier record. Open indents are unchanged: no driver and no awarded company.
- One definition, `isOpenIndentFor` in `src/utils/bookingAccess.js`, is used by detail reads, document reads, and list scope.

#### Added

- `test/booking.awardedIndent.spec.js`: another company is denied detail and documents and does not see the list entry; the awarded company still sees it.

### 2026-12-08 — Drivers can read open-indent documents (approved)

#### Changed

- Documents of an open indent (no driver, no awarded company) are readable by drivers as well as suppliers, through the booking document routes and `GET /documents/:id`. Indents awarded to a company stay limited to that company and its employee drivers. The user approved this on 2026-12-08.

#### Added

- `test/booking.awardedIndent.spec.js`: an unaffiliated driver reads an open indent's documents (200), and is denied on an awarded indent (403).

### 2026-12-11 — Staff permission sync and session restore on reload

#### Added

- `grantTemplatePermissionsToStaff` in `src/utils/staffPermissions.js`: adds a role template's permissions to every non-deleted staff member on that template. It only adds, so manually assigned permissions are kept, and running it again changes nothing.
- `src/scripts/backfill-staff-template-permissions.js` and `npm run backfill:staff-permissions`: one-off repair of existing staff records. It also lists active staff who have no role template.
- `refreshLimiter`: a separate limit for `/auth/refresh-token` that counts only failed refreshes.
- Tests: `test/staffPermissions.templateSync.spec.js`, plus a refresh-returns-user case in `test/auth.cookieScope.spec.js`.

#### Fixed

- Existing staff got 403 on master data. `seed-role-templates.js` updated the templates but never copied the changes to staff; it now calls the new helper for every template.
- Admin logged out on page reload. The refresh response now includes the user profile (no password), as login does.
- `seed-fresh.js` and `seed-organization.js` gave templates fewer permissions than `seed-role-templates.js`; all three now share the same baseline (`dashboard.view`, `notification.read`, `supplier.read`, `master-data.read`, `booking.read`).
- Every admin reload counted against the login limit (5 per 5 minutes), so the 6th reload got a 429. `/auth/refresh-token` now uses `refreshLimiter` instead of `authLimiter`.

### 2026-12-11 — DH BOSS vehicle verification: per-vehicle FASTag issuer, retryable failures, hidden RC payload

#### Added
- `src/config/dhboss.config.js`, `src/services/vehicleVerification.service.js`: DH BOSS RC (`rto_vehicle_info`) and FASTag (`fastag_details`) lookups with the soft-fail contract used by GST verification.
- `POST /api/v1/vehicles/:id/verify-external` (staff/internal/super-admin + `vehicle.verify`): runs both lookups and stores the raw payloads on `Vehicle.externalVerification`, reused for 24h unless `force: true`.
- `Vehicle.fastag.billerId`: the DH BOSS code of the bank that issued the tag. `verify-external` accepts `billerId` (14 chars, A–Z/0–9) and saves it on the vehicle.

#### Changed
- FASTag lookups use the vehicle's `fastag.billerId`, falling back to `DHBOSS_BILLER_ID`. A single env code only worked for tags from that bank.
- Choosing a different issuer skips the 24h reuse, because it is a different lookup.
- `Vehicle.externalVerification` is `select: false`: the raw RC carries owner name, address, chassis and engine numbers. Only `GET /vehicles/:id` for non-driver roles and `verify-external` load it.

#### Fixed
- If both lookups fail, nothing is stored. Before, a network error or a newly enabled feature kept returning the stored failure for 24h, and a failed forced re-fetch overwrote earlier good data.

### 2026-12-16 — Suppliers can update trip status; ownership check on status updates

#### Fixed
- `PATCH /api/v1/bookings/:id/status` returned 403 for suppliers in the driver app. `supplier` is now in the route's role list (`src/routes/booking.routes.js`).
- `BookingService.updateStatus` did not check ownership, so any driver could move any booking. Drivers now go through `assertBookingAccess` (assigned driver, or their individual-supplier trips). Suppliers may move only trips booked to them (`supplierEntity`, new `isBookedSupplier` in `src/utils/bookingAccess.js`); a supplier whose truck or driver serves another company's trip cannot move it.
- Drivers and suppliers can no longer set `cancelled` through the status route (403). Cancelling stays with `POST /:id/cancel` (owning customer, or staff with `booking.cancel`).

#### Changed
- The status route's permission guard now applies only to staff/internal (`requireForBackOffice('booking', 'update')`). Drivers and suppliers are checked by ownership in the service, so suppliers get no role-wide `booking:update`.
- `requireBookingManageForBackOffice` became `requireForBackOffice(resource, action)`; express-interest uses `requireForBackOffice('booking', 'manage')` with the same behaviour.
- `BookingService.updateStatus(bookingId, newStatus, user, metadata)` takes the requester (`req.user`) instead of a user id.

#### Added
- `test/booking.updateStatusAccess.spec.js`: own supplier, assigned driver and staff with `booking.update` allowed; other supplier, a supplier whose driver is on another company's trip, an unassigned driver and staff without `booking.update` get 403; own supplier and driver cannot cancel.

### 2026-12-16 — Unloading trips stay active

#### Fixed
- `src/config/constants.js`: `ACTIVE_BOOKING_STATUSES` now includes `unloading`. The driver app's new Start Unloading step would otherwise drop the trip off the supplier/driver Active tab (`status=active`) and live tracking before delivery was confirmed.
- `src/services/booking.service.js`: the driver LR-pending filter and the branch KPI's dispatched statuses used their own hardcoded lists without `unloading`; both now use `ACTIVE_BOOKING_STATUSES`.

#### Added
- `test/booking.updateStatusAccess.spec.js`: an unloading trip is listed in the supplier's active bookings and in the driver's LR-pending list; a trip moves reached-destination → unloading → delivered (skipping unloading is 400).

### 2026-12-16 — Unloading treated as an on-trip status

#### Fixed
- `src/services/tracking.service.js`: GPS pings are accepted while `unloading` (they were rejected with 400 after reached-destination); the tracking timeline labels it "Unloading".
- `src/services/document.service.js`: loading images can be uploaded while `unloading`.
- `src/services/notification.service.js`: `booking_unloading` and status `unloading` go to the delivery category; customers get "Shipment is being unloaded" instead of the raw status.
- `src/services/customer.service.js`: the customer "in-transit" filter includes `unloading` bookings.
- `src/scripts/backfill-notification-categories.js`: its copy of `deriveCategory` matches the service (unloading → delivery).
- `src/services/driver.service.js`: `unloading` counts as a completion status for return-trip availability, as advance-disbursed in the driver wallet, and as an active trip in the delete-account check.

#### Added
- `test/booking.unloadingStatus.spec.js`: GPS pings and loading-image uploads are accepted while unloading; GPS is still rejected before the trip starts; the customer in-transit filter lists unloading trips.

### 2026-12-16 — Drivers cannot delete their account mid-trip

#### Fixed
- `src/services/driver.service.js` `deleteMyAccount`: the active-trip check queried `assignedDriver` (no such Booking field) and a non-existent `loading` status, so it never matched and drivers could delete their account during a trip. It now queries `driver` with `ACTIVE_BOOKING_STATUSES` (assigned through unloading) and ignores soft-deleted bookings.

#### Added
- `test/driver.deleteMyAccount.spec.js`: deletion is blocked while a trip is assigned, at pickup, loaded, in transit or unloading, and allowed once delivered.

### 2026-12-17 — Set sentAt on notification creation

#### Fixed
- `NotificationService.sendNotification` now sets `sentAt` on created notifications (single and bulk recipient paths). Previously `sentAt` was never set (`markAsSent` is unused), so clients reading it got `undefined` and showed "Invalid Date".

#### Added
- `test/notification.sentAt.spec.js` covering both paths.

2026-12-19 | cloudtruck-backend | src/services/booking.service.js, test/booking.cancelAccess.spec.js | customer cancel with a "Quote declined:" reason now requires an open quote (quoted, priced, not accepted), else 409; other cancels and staff unchanged
2026-12-19 | cloudtruck-backend | src/services/booking.service.js | Refactor only: extracted `findLiveBookingOr404` (setQuote, acceptQuote lookup) and `notifyBestEffort` (best-effort notification try/catch for status, quote, quote-accepted and driver notifications); behavior, messages and payloads unchanged.
2026-12-19 | cloudtruck-backend | src/middlewares/rateLimiter.middleware.js, src/routes/booking.routes.js | Added quoteAcceptLimiter (20 requests per 15 min per user) on PATCH /bookings/:id/quote/accept
