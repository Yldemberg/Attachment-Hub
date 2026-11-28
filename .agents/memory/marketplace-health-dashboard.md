---
name: Marketplace health dashboard
description: The dashboard must use iHub's existing marketplace connections and API flows.
---

The marketplace health dashboard must reuse iHub's existing OAuth-connected accounts and server-side APIs. Do not add a separate credential or token store.

**Why:** the user asked to reuse iHub's connections and APIs.

**How to apply:** use the generated iHub API hooks and keep marketplace authorization inside the existing iHub flow.
