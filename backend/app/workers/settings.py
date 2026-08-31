"""The worker as a process of its own: arq app.workers.settings.WorkerSettings"""

from app.core.config import Settings
from app.workers.worker import worker_options

WorkerSettings = worker_options(Settings())  # arq takes a dict as well as a class
