"""Rubric Feedback Agent package entrypoint (loads .env before importing agent)."""

from dotenv import load_dotenv

load_dotenv()

from . import agent  # noqa: E402

__all__ = ["agent"]
