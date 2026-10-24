"""Job runtime: the worker, the job scheduler, job handlers and the `JobSystem` that wires them.

Sits above the domain packages and the `jobs` core (queue, registry, policy); the domain
packages must never import from here.
"""
