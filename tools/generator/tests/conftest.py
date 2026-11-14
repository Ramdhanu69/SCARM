import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def pytest_addoption(parser):
    parser.addoption("--runslow", action="store_true", help="also run the 200-seed template sweeps")


def pytest_configure(config):
    config.addinivalue_line("markers", "slow: 200-seed sweeps (run with --runslow or -m slow)")


def pytest_collection_modifyitems(config, items):
    if config.getoption("--runslow") or "slow" in (config.getoption("-m") or ""):
        return
    skip = pytest.mark.skip(reason="slow sweep: use --runslow")
    for item in items:
        if "slow" in item.keywords:
            item.add_marker(skip)
