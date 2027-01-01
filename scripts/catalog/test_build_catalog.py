#!/usr/bin/env python3
"""Unit tests for build_catalog.py -- stdlib unittest only.

Run as part of the whole package:
    python3 -m unittest discover -s scripts/catalog
"""

from __future__ import annotations

import unittest

import build_catalog as builder


class ProvenanceTests(unittest.TestCase):
    def test_urls_are_kept_as_given(self) -> None:
        self.assertEqual(
            builder.describe_source(builder.DEFAULT_SOURCE_URL), builder.DEFAULT_SOURCE_URL
        )

    def test_local_files_only_keep_their_name(self) -> None:
        self.assertEqual(
            builder.describe_source("/home/someone/docs/configuration.rst"),
            "file:configuration.rst",
        )

    def test_artifact_records_the_sources_it_was_given(self) -> None:
        artifact = builder.build_artifact(
            {"entries": []}, "file:a.rst", "aa", "file:b.md", None, "bb"
        )
        provenance = artifact["provenance"]
        self.assertEqual(provenance["sourceUrl"], "file:a.rst")
        self.assertEqual(provenance["sitesUrl"], "file:b.md")


if __name__ == "__main__":
    unittest.main()
