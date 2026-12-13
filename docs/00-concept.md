# **Mercanta — Product Definition & Engineering Blueprint**

> Source note: this document was originally drafted under the working name "Isoko". All occurrences have been replaced with **Mercanta**. Pasted rendering artifacts (image links, inline diagram CSS) were removed and the Mermaid diagram in §4.1 was reconstructed. The naming-alternatives section (formerly §11) was dropped because it only compared candidate names for the old working name; later sections keep their original numbering.

This is a product specification that serves three purposes simultaneously:

1. A clear product vision and scope for stakeholders.
2. An architectural and domain-design reference for engineering.
3. A set of executable instructions for Claude Code to build the product incrementally without losing architectural consistency.

Mercanta is not simply a POS application. It is a **supermarket operating system**, with checkout, inventory, procurement, food production and financial operations sharing one coherent business model.

The refinements below:

- Make offline operation a core architectural property, not just a POS feature.
- Treat food production and recipe costing as first-class retail capabilities.
- Make fiscal compliance a separate, replaceable integration boundary.
- Distinguish commercial multi-tenancy from the operational structure of a supermarket.
- Define precise transaction, inventory and accounting invariants.
- Establish measurable acceptance criteria for every development slice.
- Make the first release commercially deployable, maintainable and demonstrable.

## **1. Refined product positioning**

# **Mercanta**

An integrated supermarket operating system

**One platform. Every operation. Complete control.**

Mercanta brings together checkout, inventory, purchasing, supplier management, pricing, food production, customer loyalty and financial intelligence in one integrated retail platform.

Designed for the realities of East African retail, Mercanta combines the reliability of local-first computing with the convenience of centralized management.

Offline-first · On-premises · Multi-tenant ready · East Africa focused

### **Product vision**

Build a modern, modular and commercially scalable supermarket operating system for Rwanda and the wider East African market.

Unlike conventional till systems that primarily focus on recording sales, Mercanta manages the complete supermarket value chain: from supplier procurement and goods receiving to inventory, checkout, food production, customer relationships, financial operations and management reporting.

The system must be:

- **Reliable:** Checkout continues during internet and central-server interruptions.
- **Fast:** Product scans appear on screen in under 100 ms under normal operating conditions.
- **Integrated:** Sales, stock, purchasing, production and financial records remain consistent.
- **Traceable:** Every important business operation has an auditable history.
- **Adaptable:** Supports supermarkets, mini-markets, grocery stores and supermarket chains.
- **Locally relevant:** Designed around Rwanda's fiscal, payment, language and operational requirements.
- **Commercially viable:** Can be installed, configured, maintained and upgraded across independent customer installations.

### **Product philosophy**

One fundamental rule:

**A transaction should be recorded once and its business consequences should propagate consistently throughout the system.**

For example, selling a prepared coffee should simultaneously:

1. Record the sale.
2. Calculate the applicable tax.
3. Record the payment.
4. Consume the recipe ingredients.
5. Update inventory.
6. Recognize revenue and cost of goods sold.
7. Award loyalty points, where applicable.
8. Update management reporting.

This is what makes Mercanta an operating system rather than a collection of disconnected applications.

## **2. Important refinements to the original brief**

| Area                 | Refinement                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Multi-tenancy        | Separate SaaS-level tenants, companies, branches, warehouses and tills. Even an on-prem installation should support one or more companies. |
| Offline architecture | Each till has its own durable local database, outbox and synchronization worker.                                                           |
| Inventory            | Immutable stock movement ledger with derived balances and reservations.                                                                    |
| Sales                | Completed transactions are append-only; corrections use reversals and compensating transactions.                                           |
| Payments             | Separate payment initiation, authorization, settlement and reconciliation.                                                                 |
| Fiscalization        | Fiscal transaction lifecycle must be separate from ordinary sale completion.                                                               |
| Accounting           | Implement a financial posting engine from the beginning, even if the full accounting interface comes later.                                |
| Food production      | Recipe, production batch, ingredient consumption and traceability are core domain concepts.                                                |
| Hardware             | Standardized device interfaces with simulators and replaceable drivers.                                                                    |
| Reporting            | Operational dashboards backed by reliable transactional data and reporting projections.                                                    |
| Migration            | Include configurable imports, validation, reconciliation and migration reports.                                                            |

One particularly important distinction: an offline sale and a fiscalized sale are not necessarily the same thing. The product must explicitly manage fiscal submission, acknowledgement, pending status and recovery according to the applicable RRA requirements. It must never silently treat an unconfirmed fiscal transaction as successfully fiscalized.

## **3. Rwanda fiscal compliance: an important finding**

Official RRA material identifies VSDC as the integration mechanism for businesses that have their own invoicing systems. It is not simply an ordinary REST API that any POS can call without approval.

The official documentation establishes:

- A supermarket using its own invoicing software can apply for VSDC integration.
- The taxpayer must obtain RRA approval.
- The integration requires a Certified Invoicing System (CIS) and VSDC technical compliance.
- RRA publishes technical specifications and certification checkpoints.
- The VSDC acts as a communication bridge between the private invoicing system and RRA's EBM infrastructure.

Official references (to be re-verified during the fiscal research task):

- RRA — About EBM and VSDC integration: https://www.rra.gov.rw/en/about-ebm
- RRA — VSDC Technical Specification v1.0.5: https://www.rra.gov.rw/fileadmin/user_upload/VSDC_SPECIFICATION_DOCUMENT_v1.0.5_okay.pdf
- RRA — EBM 2.1 documentation and API downloads: https://myrra.rra.gov.rw/main/signup/indexLearnMore
- RRA — Electronic Sales Devices legislation: https://www.rra.gov.rw/fileadmin/img/legislation.html

Design implication

The fiscal integration must be a dedicated engineering workstream. We should not declare Mercanta production-ready for Rwanda until its CIS certification requirements, VSDC integration, fiscal receipt generation and offline compliance behaviour have been verified with RRA.

There is also an important offline constraint: the available VSDC specification describes a 24-hour connectivity-related restriction on issuing receipt numbers after receipt signatures have been issued. Therefore, a 72-hour offline checkout requirement cannot automatically be interpreted as permission to issue 72 hours of fiscal invoices offline.

Two separate operational guarantees are therefore defined:

- Local POS availability: target 72 hours.
- Fiscal receipt issuance: strictly governed by the approved RRA mechanism and its offline limits.

This distinction should be reflected in the product requirements, acceptance tests and user interface.

## **4. Refined functional architecture**

Eight business domains, rather than treating every feature as an independent module.

| Domain                 | Included capabilities                                                     |
| ---------------------- | ------------------------------------------------------------------------- |
| Retail                 | Catalogue, pricing, promotions, POS, returns and loyalty                  |
| Supply chain           | Business partners, purchasing, receiving and supplier invoices            |
| Inventory              | Stock ledger, warehouses, batches, expiry, transfers and valuation        |
| Production             | Recipes, BOMs, production orders, food service and traceability           |
| Finance                | Payments, reconciliation, expenses, accounting postings and reporting     |
| Fiscal & integrations  | EBM/VSDC, payment providers, notifications and external APIs              |
| Workforce & governance | Users, tills, shifts, roles, approvals and audit                          |
| Platform               | Multi-tenancy, synchronization, administration, observability and backups |

### **4.1 A business transaction engine**

Rather than implementing sales, stock and financial posting as unrelated operations, introduce a shared transaction orchestration layer.

```mermaid
flowchart TD
    A[Business Operation] --> B[Domain Transaction]
    B --> C[Validate Business Rules]
    C --> D[Commit Transaction]
    D --> E[Record Immutable Events]
    E --> F[Update Stock Ledger]
    F --> G[Generate Financial Postings]
    G --> H[Trigger Fiscal Workflow]
    H --> I[Update Reporting Projections]
    I --> J[Publish Integration Events]
```

The business operation is committed locally first, while dependent asynchronous workflows are tracked separately.

Use the transactional outbox pattern to ensure that events are not lost between database commits and background processing.

Do not allow a failed notification, report generation or payment reconciliation job to roll back an already completed sale.

### **4.2 Food production has its own lifecycle**

Three concepts:

1. Recipe: defines ingredients, quantities, yield, modifiers and expected cost.
2. Production order: records the actual preparation of a batch.
3. Production batch: represents the finished goods, quantity, expiry and traceability.

A coffee prepared on demand and a batch of 200 meatballs should not use identical workflows.

For make-to-order products, use controlled ingredient backflushing. For batch production, record actual consumption and finished output.

This also enables a valuable management capability: comparing theoretical ingredient usage with actual consumption to identify wastage and cost leakage.

## **5. Refined development methodology**

### **Gate 1 — Product and domain design**

No application code until these documents exist:

| Document                       | Responsibility                                                     |
| ------------------------------ | ------------------------------------------------------------------ |
| `docs/00-product-brief.md`     | Vision, personas, scope, requirements and acceptance criteria      |
| `docs/01-domain-model.md`      | Entities, relationships, aggregates, invariants and state machines |
| `docs/02-architecture.md`      | Architecture, technology choices, deployment and ADRs              |
| `docs/03-offline-sync.md`      | Local databases, event contracts, synchronization and recovery     |
| `docs/04-fiscal-compliance.md` | RRA requirements, certification, EBM/VSDC workflows                |
| `docs/05-delivery-roadmap.md`  | Vertical slices, dependencies and milestones                       |
| `docs/PROGRESS.md`             | Completed work, current state and next actions                     |
| `CLAUDE.md`                    | Repository conventions, commands and architectural guardrails      |

Each ADR should contain: Context, Decision, Alternatives considered, Consequences, Revisit conditions.

### **Gate 2 — Vertical slice planning**

Every slice must demonstrate a working business capability across the database, API, UI, tests and deployment environment.

The first slice should be deliberately small:

**Scan product → add to cart → accept cash → persist locally → print receipt → synchronize → show sale and stock movement in back office.**

### **Gate 3 — Quality and acceptance**

A slice is not complete simply because its UI works. It must have:

- Domain tests.
- API integration tests.
- UI tests where appropriate.
- Error handling.
- Audit coverage.
- Documentation.
- Reproducible local deployment.

### **Gate 4 — Demonstration and approval**

At the end of every slice:

1. Demonstrate the completed workflow.
2. Show automated test results.
3. Explain architectural decisions.
4. Identify outstanding limitations.
5. Obtain approval before moving to the next slice.

## **6. Technology decisions to record in ADRs**

| Area               | Decision            | Rationale                                |
| ------------------ | ------------------- | ---------------------------------------- |
| Monorepo           | pnpm + Turborepo    | Shared packages and coordinated builds   |
| Language           | TypeScript          | Consistent application development       |
| Backend            | NestJS              | Modular domain-oriented backend          |
| Back office        | Next.js             | Administrative interface                 |
| POS frontend       | React + TypeScript  | Fast, touch-friendly interface           |
| Central database   | PostgreSQL + Prisma | Reliable transactional storage           |
| POS local database | SQLite              | Durable local transactions               |
| Cache              | Redis               | Central caching and coordination         |
| Background jobs    | BullMQ              | Retries, reporting and scheduled tasks   |
| UI                 | shadcn/ui           | Reusable design system                   |
| Identity           | Keycloak            | Centralized authentication               |
| Testing            | Vitest + Playwright | Unit, integration and end-to-end testing |
| Deployment         | Docker Compose      | Straightforward on-premises installation |

### **Main architectural recommendation: Tauri 2 + SQLite for POS**

Evaluate Tauri 2 as the preferred POS desktop shell, with a shared React POS application.

For Android terminals, assess Tauri 2 Android support and hardware plugin compatibility. If peripheral support proves inadequate, use a Capacitor Android shell sharing the same POS frontend and domain packages.

Why not just a PWA? Supermarket peripherals introduce additional complications:

- USB receipt printing.
- Bluetooth printers.
- Cash drawer control.
- Weighing scales.
- Reliable background synchronization.
- Durable local transaction storage.

A native-capable shell gives more control over these integrations.

**Proposed POS structure:**

```
apps/pos/
├── src/
│   ├── application/
│   ├── components/
│   ├── features/
│   ├── hardware/
│   ├── offline/
│   └── routes/
├── src-tauri/
│   ├── src/
│   └── capabilities/
└── tests/
```

The POS must not directly depend on the central PostgreSQL database.

Instead:

- SQLite stores the local product cache, configuration and sales.
- A durable outbox records synchronization work.
- The sync engine communicates with the central API.
- The central API validates and accepts transactions idempotently.
- The central inventory ledger records accepted stock movements.

Prisma should manage the central PostgreSQL schema. For local SQLite, use a separate SQLite persistence adapter rather than forcing the central Prisma schema and database conventions onto the terminal.

### **Multi-tenancy clarification**

Even though the first installation is a single supermarket, model:

```
Platform
  └── Tenant
       └── Company
            ├── Branch
            │    ├── Till
            │    ├── Warehouse
            │    └── Departments
            └── Users
```

You may eventually install Mercanta for 50 independent supermarket businesses, each with their own company, branches, users, products and financial records.

A single-business on-premises deployment should simply be a tenant with its own isolated installation.

## **7. Refined vertical slice roadmap**

Proposed sequence, subject to architecture and dependency validation.

1. **Slice 0 — Engineering foundation**
   - Product and architecture documents.
   - Monorepo and package conventions.
   - CI/CD and automated checks.
   - Docker development environment.
   - Database migrations and seed infrastructure.
2. **Slice 1 — Offline checkout** (first demonstrable milestone)
   - Product catalogue.
   - Barcode scanning.
   - Cart and cash payment.
   - Local SQLite persistence.
   - Receipt printer simulator.
   - Durable outbox and synchronization.
   - Back-office sale and stock visibility.
3. **Slice 2 — Till operations**
   - Cashier authentication.
   - Till opening and closing.
   - Cash float and cash movements.
   - Cash reconciliation.
   - Suspended sales.
   - Refunds and voids.
4. **Slice 3 — Inventory**
   - Product units and barcode conversions.
   - Stock ledger.
   - Warehouses and locations.
   - Stock receiving and adjustments.
   - Batch and expiry tracking.
   - Stocktaking.
5. **Slice 4 — Purchasing and suppliers**
   - Business partners.
   - Purchase requisitions.
   - Purchase orders and approvals.
   - Goods receiving.
   - Supplier invoices.
   - Three-way matching and payables.
6. **Slice 5 — Fiscal and payment integrations**
   - FiscalProvider abstraction.
   - RRA VSDC integration.
   - Fiscal receipt lifecycle.
   - Mobile Money adapters.
   - Payment reconciliation.
7. **Slice 6 — Food production**
   - Recipes and BOMs.
   - Ingredient consumption.
   - Production orders.
   - Finished product batches.
   - Coffee and deli modifiers.
   - Traceability and food costing.
8. **Slice 7 — Finance and customers**
   - Double-entry posting engine.
   - Expenses and cashbook.
   - Customer accounts.
   - Loyalty and vouchers.
   - Supplier and customer statements.
9. **Slice 8 — Management and commercial readiness**
   - Management dashboards.
   - Advanced reporting.
   - Notifications.
   - Import and migration tools.
   - Tenant provisioning.
   - Installer, backup and recovery tooling.
   - Security and performance validation.

A mandatory synchronization test suite should be introduced early, not deferred to Slice 5. It should simulate:

- Internet disconnection.
- Central server downtime.
- Repeated synchronization requests.
- Terminal restarts.
- Out-of-order events.
- Duplicate event delivery.
- Conflicting stock adjustments.
- Expired local sessions.
- Central server recovery.

This is essential to making the 72-hour offline requirement credible.

## **8. Important domain invariants**

To be written explicitly in `docs/01-domain-model.md`.

| Domain          | Invariant                                                                           |
| --------------- | ----------------------------------------------------------------------------------- |
| Sales           | A completed sale cannot be silently edited or deleted.                              |
| Payments        | A payment cannot be captured twice for the same payment intent.                     |
| Inventory       | Stock changes must have a traceable movement record.                                |
| Stock           | On-hand balances are derived from movements and reservations.                       |
| Pricing         | The price and tax treatment applied to a completed sale are preserved historically. |
| Procurement     | Received quantities cannot exceed approved tolerances without authorization.        |
| Production      | Ingredient consumption and finished output must be traceable.                       |
| Accounting      | Every posted journal entry must balance.                                            |
| Fiscal          | Fiscal acknowledgement and receipt identifiers must be preserved.                   |
| Synchronization | Replaying an accepted event cannot create another business transaction.             |
| Security        | Privileged operations require explicit authorization and audit records.             |

### **State machines to specify**

At minimum:

- Sale: Draft → Pending Payment → Completed → Partially Refunded / Refunded.
- Payment: Initiated → Pending → Authorized → Settled / Failed / Reversed.
- Fiscal document: Pending → Submitted → Acknowledged / Rejected → Reconciliation Required.
- Purchase order: Draft → Submitted → Approved → Partially Received → Received / Closed.
- Goods receipt: Draft → Inspected → Accepted / Partially Accepted / Rejected → Posted.
- Production order: Draft → Planned → In Progress → Completed / Cancelled.
- Stock transfer: Draft → Approved → In Transit → Received / Partially Received.
- Cashier session: Open → Suspended → Closed → Reconciled.

## **9. Definition of done for Slice 1**

### **Slice 1 acceptance criteria**

A cashier can complete a cash sale without an internet connection and have that sale reliably synchronized to the central system.

**Functional acceptance**

- Product can be retrieved by barcode.
- Scan-to-display latency is below 100 ms at p95 on the agreed test hardware.
- Cashier can add products and quantities.
- Total is calculated using integer minor units.
- Cash payment is accepted and change calculated.
- Sale is durably stored in local SQLite.
- Receipt is printed using a simulated printer.
- Sale remains available after terminal restart.
- Synchronization transfers the sale to the central API.
- Replaying synchronization does not duplicate the sale.
- Back office shows the completed sale.
- Central stock ledger reflects the sale.

**Failure acceptance**

- Internet disconnects during a sale.
- API becomes unavailable.
- Terminal is restarted with unsynchronized sales.
- Sync is interrupted and resumed.
- The same outbox event is delivered multiple times.
- No committed sale is lost or duplicated.

**Engineering acceptance**

- Automated unit tests.
- API integration tests.
- Playwright checkout tests.
- Database migrations.
- Seed data.
- Documented local startup commands.
- Updated `docs/PROGRESS.md` and `CLAUDE.md`.

One qualification: Slice 1 is a software demonstration of offline cash sales, not yet a certified fiscal invoicing implementation. Fiscal acceptance belongs to the dedicated compliance milestone.

## **10. Commercial readiness considerations**

Mercanta should be designed as a product that another supermarket can install without the developers manually configuring its entire environment.

Eventually required:

- Repeatable installation package.
- Tenant/company provisioning wizard.
- Initial administrator setup.
- Branch and till configuration.
- Product import from Excel/CSV.
- Opening stock import.
- Supplier import.
- Configurable tax and currency.
- Backup scheduling.
- Versioned database migrations.
- Controlled software upgrades.
- License management.
- Support diagnostics export.
- Customer data export.

The demo tenant should include approximately 500 realistic products, plus realistic operational data:

- Grocery and household products.
- Beverages.
- Fresh produce.
- Meat and poultry.
- Bakery items.
- Dairy products.
- Imported products.
- Multiple suppliers.
- Product barcode variants.
- Different tax categories.
- At least one meatball recipe and a coffee menu.
- Example production batches, purchase orders and sales.

## **12. Final direction before implementation**

The refined brief is the source of truth. Execution instruction:

# Mercanta — Engineering Execution Directive

You are the principal software architect and lead engineer responsible for building Mercanta, an offline-first, commercially deployable supermarket operating system.

## Your first responsibility

Do not start writing application code immediately.

First, analyze the complete Mercanta product brief and produce:

1. `docs/00-product-brief.md`
2. `docs/01-domain-model.md`
3. `docs/02-architecture.md`
4. `docs/03-offline-sync.md`
5. `docs/04-fiscal-compliance.md`
6. `docs/05-delivery-roadmap.md`
7. `docs/PROGRESS.md`
8. `CLAUDE.md`

Include domain entities, relationships, business invariants, state machines, architecture decisions, security boundaries, integration contracts and acceptance criteria.

## Architecture requirements

- TypeScript monorepo using pnpm and Turborepo.
- NestJS modular backend.
- Next.js back-office application.
- React-based offline-first POS.
- PostgreSQL and Prisma for central persistence.
- SQLite for local POS persistence.
- Redis and BullMQ for background processing.
- Keycloak for authentication.
- shadcn/ui for shared UI components.
- Automated testing and Docker-based development environment.

Evaluate Tauri 2 for Windows and Android POS deployment, including actual peripheral compatibility. Document alternatives and decisions in ADRs.

## Critical engineering principles

1. Offline checkout must work independently of central server availability.
2. All financial calculations must avoid floating-point arithmetic.
3. Sales and stock movements must be traceable and immutable after posting.
4. Synchronization must be idempotent, durable and resumable.
5. Stock balances must be derived from a movement ledger.
6. Financial postings must balance.
7. Fiscal compliance must use a replaceable FiscalProvider abstraction.
8. Never claim RRA compliance without verified specifications and certification.
9. Hardware must be abstracted behind interfaces with working simulators.
10. Write automated tests throughout development.

## Development workflow

First present:

- Architectural assessment.
- Assumptions.
- ADR proposals.
- Initial domain model.
- Implementation sequence.
- Vertical slice plan.

Ask no more than five genuinely blocking clarification questions. Record non-blocking assumptions in the architecture documents.

Do not start implementation until the initial design and Slice 1 plan have been presented for review.

After approval, build incrementally. Every slice must work end to end, include tests, be demonstrable and update `docs/PROGRESS.md` and `CLAUDE.md`.

## First implementation milestone

Deliver an offline cash sale:

Barcode scan → cart → cash payment → local SQLite persistence → simulated receipt printing → synchronization → central API → updated back-office sale and inventory.

Demonstrate the complete workflow, including network interruption, terminal restart and duplicate synchronization attempts.

Do not prematurely implement all modules. Establish a reliable architectural foundation and deliver working vertical slices.

**Three decisions to confirm before the detailed design is finalized:**

1. Should the first POS hardware target be Windows touchscreen terminals, Android terminals, or both equally?
2. Should the commercial product initially be licensed per supermarket installation, or should it also support centrally hosted SaaS customers from the outset?
3. Should RRA VSDC certification be pursued for Mercanta as a software product/vendor, so different supermarket customers can use the same certified integration?

Everything else can initially be handled through documented architectural assumptions.

Overall recommendation: build Mercanta as a serious retail platform from day one, but release it incrementally. The first priority is a checkout and inventory engine that never loses a sale.
