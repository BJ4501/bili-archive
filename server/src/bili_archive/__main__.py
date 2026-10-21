import logging
import sys

import uvicorn
from pydantic import ValidationError

from .app import create_app
from .config import get_settings
from .logredact import install_redaction
from .scheduler import job_system


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    install_redaction()
    try:
        settings = get_settings()
    except ValidationError as exc:
        errors = "; ".join(
            f"{'.'.join(map(str, e['loc'])) or 'settings'}: {e['msg']}"
            for e in exc.errors(include_input=False, include_url=False)
        )
        logging.critical("invalid configuration, refusing to start: %s", errors)
        sys.exit(2)
    app = create_app(settings, scheduler_factory=job_system)
    uvicorn.run(app, host=settings.host, port=settings.port, log_config=None)


if __name__ == "__main__":
    main()
