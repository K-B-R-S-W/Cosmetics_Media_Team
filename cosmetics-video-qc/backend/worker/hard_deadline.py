"""Process-level hard deadline.

WHY THIS EXISTS
    One job must never hold the worker process for ever. A Trends scan that outlives
    its deadline is ended by SIGKILL at the deadline (see ``HardDeadline``).

RECOVERY AFTER THE KILL (this docstring used to claim systemd restarts the worker;
    that is wrong for the deployment we actually run):
    * The worker Machine runs on Fly with ``[[restart]] policy = "no"``
      (fly.worker.toml). It is NOT restarted after a SIGKILL, and there is no systemd.
    * The Machine is on-demand. A pending queue row makes the web app call the
      Machines API, which STARTS the (stopped) Machine; ``worker/runner.py`` then runs
      its startup recovery, which fails the killed run and closes its queue row
      (``_recover_stale_trend_runs`` -> ``reap_stale_running_runs``). That is the real
      recovery, and it needs new work to arrive.
    * To avoid waiting for that, ``on_timeout`` lets the job close its own row in the
      ~3 s before the SIGKILL, so the banner clears immediately instead of waiting for
      the age-based reaper.
"""
from __future__ import annotations

import logging
import os
import signal
import threading

logger = logging.getLogger("worker.hard_deadline")

# How long the pre-kill cleanup may take. It must be far shorter than Fly's own
# kill_timeout (60 s) and short enough that it always finishes before the SIGKILL.
CLEANUP_BUDGET_SEC = 3.0


class HardDeadline:
    """A daemon timer that ends the process, with an optional best-effort cleanup.

    ``on_timeout`` is called ONCE, before the kill, on a short budget: a DB round trip
    that closes the run is worth 3 s of the process's last moments. Every error from
    it is swallowed, because the deadline must still end the process.
    """

    def __init__(
        self,
        seconds: int,
        label: str | None = None,
        *,
        on_timeout=None,
        cleanup_budget_sec: float = CLEANUP_BUDGET_SEC,
    ):
        self.seconds = seconds
        self.label = label
        self.on_timeout = on_timeout
        self.cleanup_budget_sec = cleanup_budget_sec
        self._timer: threading.Timer | None = None

    def __enter__(self):
        self._timer = threading.Timer(self.seconds, self._fire)
        self._timer.daemon = True
        self._timer.start()
        return self

    def _flush_logs(self) -> None:
        for handler in logging.getLogger().handlers:
            try:
                handler.flush()
            except Exception:  # noqa: BLE001 - never let logging block the exit
                pass

    def _run_cleanup(self) -> None:
        """Run the caller's cleanup on its own budget; never raise, never hang.

        The callback is bounded by joining a daemon thread, so a hung DB call cannot
        turn the deadline into an indefinite wait: the process is killed either way,
        just 3 s later.
        """
        if self.on_timeout is None:
            return
        finished = threading.Event()

        def work():
            try:
                self.on_timeout()
            except BaseException:  # noqa: BLE001 - cleanup must never surface here
                logger.warning("Hard deadline cleanup failed; continuing to exit", exc_info=True)
            finally:
                finished.set()

        helper = threading.Thread(target=work, name="hard-deadline-cleanup", daemon=True)
        try:
            helper.start()
            if not finished.wait(self.cleanup_budget_sec):
                logger.warning(
                    "Hard deadline cleanup exceeded %.1fs; exiting anyway",
                    self.cleanup_budget_sec,
                )
        except Exception:  # noqa: BLE001 - never block the kill on the cleanup
            logger.warning("Hard deadline cleanup could not be started", exc_info=True)

    def _terminate(self) -> None:
        logger.critical(
            "Hard deadline exceeded after %ss%s (pid %s); terminating the worker process",
            self.seconds,
            f" for {self.label}" if self.label else "",
            os.getpid(),
        )
        self._run_cleanup()
        self._flush_logs()
        if hasattr(signal, "SIGKILL"):
            os.kill(os.getpid(), signal.SIGKILL)
        else:
            # Windows has no SIGKILL; exit with the conventional 128 + 9 status.
            os._exit(137)

    def _fire(self) -> None:
        try:
            self._terminate()
        except BaseException:  # noqa: BLE001 - the deadline must always end the process
            logger.critical("Hard deadline callback failed; exiting the worker process", exc_info=True)
            self._flush_logs()
            os._exit(137)

    def __exit__(self, exc_type, exc, traceback):
        if self._timer:
            self._timer.cancel()
        return False
