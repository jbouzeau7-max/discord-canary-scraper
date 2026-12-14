"""Pure scheduling policy for the mobile GitHub Actions dispatch."""


def mobile_dispatch_due(
    now: float,
    last_dispatch: float,
    last_attempt: float,
    interval_seconds: float,
    retry_seconds: float,
) -> bool:
    """Return whether a mobile dispatch may be attempted at ``now``."""
    if last_dispatch and now - last_dispatch < interval_seconds:
        return False
    if last_attempt and now - last_attempt < retry_seconds:
        return False
    return True
