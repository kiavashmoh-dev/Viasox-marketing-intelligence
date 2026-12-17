"""Loads the installed skill's own brieflib / doc_builder (never copied) and runs its check.py and renderer."""
import importlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

SKILLS_DIR = os.path.expanduser(os.environ.get('VX_SKILLS_DIR') or '~/.claude/skills')
NODE = os.environ.get('VX_NODE') or os.path.expanduser('~/local/node/bin/node')
PYTHON = os.environ.get('VX_PYTHON') or sys.executable or '/usr/bin/python3'

_loaded = {}


# Formats with a skill of their own (the same table as lib/formats.mjs): used once that skill is installed.
OWN = {'ai-drama': 'ai-drama-scripts', 'ai-animation': 'ai-animation-scripts', 'ai-song': 'ai-song-scripts',
       'ai-lifestyle': 'ai-lifestyle-scripts', 'editing': 'editing-scripts'}


def skill_for_format(format_id):
    """The format's own skill when it is installed, else weekly-scripts. An AI drama always names its own."""
    name = OWN.get(format_id)
    if name and (format_id == 'ai-drama' or os.path.exists(os.path.join(SKILLS_DIR, name, 'SKILL.md'))):
        return os.path.join(SKILLS_DIR, name)
    return os.path.join(SKILLS_DIR, 'weekly-scripts')


def scripts_dir(skill):
    return os.path.join(skill, 'scripts')


def load(skill, week_dir):
    """(brieflib, doc_builder) from the skill's scripts folder. brieflib reads its week from WEEK_DIR at import time,
    so WEEK_DIR is pointed at a folder with no week.json; the caller sets the pace itself."""
    key = scripts_dir(skill)
    if key in _loaded:
        return _loaded[key]
    if not os.path.exists(os.path.join(key, 'brieflib.py')):
        raise FileNotFoundError(f"The skill's scripts were not found at {key}.")
    os.environ['WEEK_DIR'] = week_dir
    for m in ('brieflib', 'doc_builder'):
        sys.modules.pop(m, None)
    sys.path.insert(0, key)
    try:
        bl = importlib.import_module('brieflib')
        db = importlib.import_module('doc_builder')
    finally:
        sys.path.remove(key)
    _loaded[key] = (bl, db)
    return bl, db


def run_check(skill, doc, week_entry, week_shared, timeout=90):
    """Runs the skill's check.py on this one brief with a one-brief week.json. -> (lines, error or None).
    lines = [(level, text)] with level 'problem' (!!) or 'judge' (??)."""
    tmp = tempfile.mkdtemp(prefix='vx-check-')
    try:
        os.makedirs(os.path.join(tmp, 'briefs'))
        with open(os.path.join(tmp, 'briefs', 'brief.json'), 'w', encoding='utf-8') as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
        week = dict(week_shared or {})
        week['briefs'] = {doc['title']: week_entry}
        with open(os.path.join(tmp, 'week.json'), 'w', encoding='utf-8') as f:
            json.dump(week, f, ensure_ascii=False, indent=1)
        env = dict(os.environ, WEEK_DIR=tmp, PYTHONDONTWRITEBYTECODE='1')
        p = subprocess.run([PYTHON, os.path.join(scripts_dir(skill), 'check.py'), os.path.join(tmp, 'briefs'),
                            os.path.join(tmp, 'week.json')], cwd=tmp, env=env, capture_output=True, text=True, timeout=timeout)
        if p.returncode not in (0, 1) or 'Traceback' in p.stderr:
            last = (p.stderr.strip().splitlines() or ['no output'])[-1]
            return [], f"The checker could not run on this brief ({last[:160]})."
        out = []
        for ln in p.stdout.splitlines():
            m = re.match(r'^\s*(!!|\?\?) (.*)$', ln)
            if m:
                out.append(('problem' if m.group(1) == '!!' else 'judge', m.group(2).strip()))
        return out, None
    except subprocess.TimeoutExpired:
        return [], "The checker took too long and was stopped."
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def render_docx(skill, doc, out_path, timeout=120):
    """Renders doc with the skill's own render-briefs.mjs into out_path (written via a temp file, then renamed)."""
    tmp = tempfile.mkdtemp(prefix='vx-render-')
    try:
        jd, od = os.path.join(tmp, 'json'), os.path.join(tmp, 'out')
        os.makedirs(jd)
        with open(os.path.join(jd, 'brief.json'), 'w', encoding='utf-8') as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
        env = dict(os.environ, PATH=os.path.dirname(NODE) + os.pathsep + os.environ.get('PATH', ''))
        p = subprocess.run([NODE, os.path.join(scripts_dir(skill), 'render-briefs.mjs'), jd, od], env=env,
                           capture_output=True, text=True, timeout=timeout)
        produced = os.path.join(od, f"{doc['title']}.docx")
        if p.returncode != 0 or not os.path.exists(produced):
            last = ((p.stderr or p.stdout).strip().splitlines() or ['no output'])[-1]
            raise RuntimeError(f"The Word document could not be made ({last[:200]}).")
        part = out_path + '.part'
        shutil.copyfile(produced, part)
        os.replace(part, out_path)
        return out_path
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
