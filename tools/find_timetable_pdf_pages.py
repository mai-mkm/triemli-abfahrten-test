"""Findet Fahrplanseiten mit PyMuPDF und gezielter Texterkennung in Tesseract."""

from argparse import ArgumentParser
from hashlib import file_digest, sha256
from os import environ
from pathlib import Path
import json
import re
import subprocess
from tempfile import NamedTemporaryFile
from time import perf_counter

import fitz


def matching_lines(text, pattern):
    return list(dict.fromkeys(line.strip() for line in text.splitlines() if pattern.search(line)))


def scan_image(page, cache_file, language, thread_limit):
    if cache_file is not None and cache_file.exists():
        return cache_file.read_text(encoding="utf-8"), True

    scale = min(2.5, 2400 / max(page.rect.width, page.rect.height))
    image = page.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csGRAY, alpha=False)
    environment = dict(environ)
    environment["OMP_THREAD_LIMIT"] = thread_limit
    result = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", language, "--psm", "11"],
        input=image.tobytes("png"), capture_output=True, check=True, timeout=45,
        env=environment,
    )
    text = result.stdout.decode("utf-8")
    if cache_file is not None:
        temporary_file = None
        try:
            with NamedTemporaryFile(mode="w", encoding="utf-8", dir=cache_file.parent, delete=False) as file:
                temporary_file = Path(file.name)
                file.write(text)
            temporary_file.replace(cache_file)
        finally:
            if temporary_file is not None:
                temporary_file.unlink(missing_ok=True)
    return text, False


def scan_document(args):
    started = perf_counter()
    pattern = re.compile(args.pattern, re.IGNORECASE)
    with args.pdf.open("rb") as file:
        checksum = file_digest(file, "sha256").hexdigest()

    with fitz.open(args.pdf) as document:
        page_text = [page.get_text() for page in document]
        matches = {i: matching_lines(text, pattern) for i, text in enumerate(page_text)}
        text_pages = {i for i, found in matches.items() if found}
        nearby = {page for i in text_pages for page in (i - 1, i, i + 1) if 0 <= page < len(document)}
        inspection_scope = sorted(nearby or range(len(document)))

        candidates = []
        for i in inspection_scope:
            page = document[i]
            images = page.get_image_info()
            if images and any(fitz.Rect(image["bbox"]).get_area() >= page.rect.get_area() * 0.12 for image in images):
                candidates.append(i)

        candidates.sort(key=lambda i: (i in text_pages, i))
        pages_to_scan = candidates[:args.ocr_budget]
        ocr_version = None
        if pages_to_scan:
            ocr_version = subprocess.check_output(["tesseract", "--version"], text=True).splitlines()[0]
        thread_limit = environ.get("OMP_THREAD_LIMIT", "1")
        cache_settings = (checksum, fitz.VersionBind, ocr_version, "180-max2400", "11", args.language, thread_limit)
        cache_key = sha256(repr(cache_settings).encode()).hexdigest()
        if args.cache_dir is not None and pages_to_scan:
            args.cache_dir.mkdir(parents=True, exist_ok=True)

        ocr_results = {}
        for i in pages_to_scan:
            cached = args.cache_dir / f"{cache_key}.{i + 1}.txt" if args.cache_dir is not None else None
            text, used_cache = scan_image(document[i], cached, args.language, thread_limit)
            ocr_results[i] = {"lines": matching_lines(text, pattern), "cached": used_cache}

    return {
        "source_sha256": checksum,
        "elapsed_seconds": round(perf_counter() - started, 3),
        "text_pages": {i + 1: matches[i] for i in sorted(text_pages)},
        "ocr_scope_pages": [i + 1 for i in inspection_scope],
        "ocr_pages": {i + 1: result for i, result in ocr_results.items()},
        "unscanned_candidate_pages": [i + 1 for i in candidates[args.ocr_budget:]],
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="Lokaler Fahrplan oder lokale Broschüre im PDF-Format")
    parser.add_argument("pattern", help="Regulärer Ausdruck für Liniennummer oder Linienname")
    parser.add_argument("--ocr-budget", type=int, default=8, help="Höchstens so viele Seiten mit OCR lesen")
    parser.add_argument("--language", default="eng", help="Installierte Tesseract-Sprache für Liniennummern und Namen")
    parser.add_argument("--cache-dir", type=Path, help="Optionales lokales Verzeichnis für wiederverwendbare OCR-Texte")
    args = parser.parse_args()
    if args.ocr_budget < 0:
        parser.error("--ocr-budget muss mindestens null sein")

    print(json.dumps(scan_document(args), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
