#!/usr/bin/env python3
"""
Generate New Testament 40-day reading plan audio.

Input is a day number (1–40) or a range (e.g. 1-5, 16-17).
Produces one file per day at 1.5x speed with background music.
Filename format: 40天新約挑戰第01天_馬可1-4.mp3

Translation comparison:
  By default, each chapter plays: CUV Everest (or primary TTS), then TTS for
  each translation in --translations (comma-separated). Supported translations:
  cuvc/cuvs (CUV Simplified, default), cuvt (CUV Traditional),
  ncvs (New Chinese Version), lcvs (Living Chinese), clbs (Chinese Living Bible).

Usage:
  python scripts/nt40.py 1
  python scripts/nt40.py 1-5
  python scripts/nt40.py --compare False               # disable comparison
"""

import argparse
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))
from plan_utils import (
    BOOK_CHINESE,
    BOOK_CHINESE_TW,
    chapters_to_chinese,
    chapters_to_english,
    load_plan,
)

PLAN_ID = "nt-40days"


def parse_day_range(spec: str) -> list[int]:
    """
    Parse a day specification into a list of day numbers.
    Accepts:
      - a single integer: "1" -> [1]
      - a range:          "1-5" -> [1, 2, 3, 4, 5]
    """
    spec = spec.strip()
    if "-" in spec:
        parts = spec.split("-", 1)
        try:
            start, end = int(parts[0]), int(parts[1])
        except ValueError:
            raise ValueError(f"Invalid day range: '{spec}'. Expected format: N or N-M")
        if start > end:
            raise ValueError(f"Start day {start} must be <= end day {end}")
        return list(range(start, end + 1))
    else:
        try:
            return [int(spec)]
        except ValueError:
            raise ValueError(f"Invalid day: '{spec}'. Expected an integer or range N-M")


def main():
    parser = argparse.ArgumentParser(
        description="Generate New Testament 40-day plan audio (1.5x + BGM)",
        epilog="""
Examples:
  python scripts/nt40.py 1
  python scripts/nt40.py 1-5
""",
    )
    parser.add_argument(
        "days",
        type=str,
        help="Day number (1–40) or range (e.g. 1-5, 16-17)",
    )
    parser.add_argument(
        "--date",
        type=str,
        default=None,
        help="Date folder (YYYYMMDD, default: today in PDT when -o is not specified)",
    )
    parser.add_argument(
        "-o", "--output",
        type=str,
        default=None,
        help="Output directory (default: audio/<date>/ if --date is set, else audio/nt-40days/)",
    )
    parser.add_argument(
        "--mp4",
        action="store_true",
        help="Enable MP4 video generation (disabled by default)",
    )
    parser.add_argument("--speech-volume", type=int, default=4)
    parser.add_argument(
        "--use-tts",
        action="store_true",
        help="Use TTS audio instead of Everest",
    )
    parser.add_argument(
        "--chapter-voice",
        type=str,
        choices=["male", "female", "rotate"],
        default="rotate",
        help="Voice source for Everest/David Yen (default: rotate)",
    )
    parser.add_argument(
        "--interleave-tts",
        action="store_true",
        default=False,
        help="Interleave Everest CUV and TTS CUVC chapter by chapter (default: False)",
    )
    parser.add_argument(
        "--compare",
        action="store_true",
        default=False,
        help=(
            "After each chapter, append TTS audio for comparison translations "
            "(default: False). Pairs with --trans to choose which ones."
        ),
    )
    parser.add_argument(
        "--trans",
        type=str,
        default="cuvs",
        help=(
            "Comma-separated translations to compare after each chapter "
            "(used with --compare). Supported: cuvs (CUV Simplified, default), "
            "cuvt (CUV Traditional), ncvs (New Chinese Version), lcvs (Living Chinese), "
            "clbs (Chinese Living Bible). Example: 'cuvt,ncvs,clbs'"
        ),
    )
    args = parser.parse_args()

    # Parse day range
    try:
        requested_days = parse_day_range(args.days)
    except ValueError as e:
        print(f"❌ {e}")
        return 1

    # Load plan
    plan_path = REPO_ROOT / "assets" / "bible" / "plans" / f"{PLAN_ID}.json"
    if not plan_path.exists():
        print(f"❌ Plan not found: {plan_path}")
        return 1

    plan = load_plan(plan_path)
    max_day = plan["days"]
    entries_by_day = {e["day"]: e for e in plan["entries"]}

    # Validate requested days
    invalid = [d for d in requested_days if d < 1 or d > max_day]
    if invalid:
        print(f"❌ Day(s) out of range (plan has {max_day} days): {invalid}")
        return 1

    # Collect entries
    days_to_generate = []
    for day_num in requested_days:
        entry = entries_by_day.get(day_num)
        if not entry or not entry.get("chapters"):
            print(f"⚠️  Day {day_num}: no chapters in plan, skipping.")
            continue
        days_to_generate.append((day_num, entry["chapters"]))

    if not days_to_generate:
        print("❌ No valid days to generate.")
        return 1

    if args.output:
        out_dir = Path(args.output)
    elif args.date:
        out_dir = REPO_ROOT / "audio" / args.date.strip()
    else:
        out_dir = REPO_ROOT / "audio" / PLAN_ID
    out_dir.mkdir(parents=True, exist_ok=True)

    is_vps = "VPS_WEBHOOK_SECRET" in os.environ
    filename_lang = "ascii" if is_vps else "zh-tw"

    generate = REPO_ROOT / "scripts" / "generate_plan_audio.py"

    # ── Print plan content ────────────────────────────────────────────────────
    print("\n" + "=" * 60, flush=True)
    print("Plan content", flush=True)
    print("=" * 60, flush=True)
    for day_num, chapters in days_to_generate:
        zh_cn = chapters_to_chinese(chapters, BOOK_CHINESE)
        zh_tw = chapters_to_chinese(chapters, BOOK_CHINESE_TW)
        en = chapters_to_english(chapters)
        print(f"\n--- Day {day_num} ---", flush=True)
        print("[en]",  flush=True)
        print(f"{plan.get('name', PLAN_ID)} Day {day_num}: {en}\n", flush=True)
        print("[zh_cn]", flush=True)
        print(f"{plan.get('name_zh', '读经计划')} 第{day_num}天：{zh_cn}\n", flush=True)
        print("[zh_tw]", flush=True)
        print(f"{plan.get('name_zh_tw', '讀經計劃')} 第{day_num}天：{zh_tw}\n", flush=True)

    # ── Generate MP3 files (1.5x speed + BGM) ────────────────────────────────
    print("\n" + "=" * 60, flush=True)
    print("Generating MP3 files… (1.5x + BGM)", flush=True)
    print("=" * 60, flush=True)

    for day_num, chapters in days_to_generate:
        cmd = [
            sys.executable, str(generate),
            PLAN_ID,
            "-o", str(out_dir),
            "--start-day", str(day_num),
            "--end-day",   str(day_num),
            "--speech-volume", str(args.speech_volume),
            "--use-chapter-filename",
            "--no-speed-label",
            "--speed", "1.5",
            "--bgm",
            "--bgm-splits", "1",
            "--filename-lang", filename_lang,
        ]
        if args.use_tts:
            cmd.append("--use-tts")
        if args.chapter_voice:
            cmd.extend(["--chapter-voice", args.chapter_voice])
        if args.interleave_tts:
            cmd.append("--interleave-tts")
        if args.compare:
            cmd.append("--compare")
            cmd.extend(["--trans", args.trans])

        subprocess.run(cmd, check=True)
        plan_name = plan.get('name_zh', PLAN_ID)
        print(f"✅ Day {day_num}: {plan_name}第{day_num:02d}天", flush=True)

    print(f"\nDone. Output: {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
