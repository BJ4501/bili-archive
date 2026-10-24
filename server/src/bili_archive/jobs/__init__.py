"""Job core: queue, registry, types, clock, budget, ordering and scheduling policy.

Depends only on `db`, `bili` and `config`. Import from the submodules directly; the runtime
that executes jobs lives in the top-level `runtime` package.
"""
