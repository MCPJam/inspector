"""Reads lines.py: the plain text, its words, and which word each | cue lands on."""
import re
from lines import LINES, VOICE
NUM = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split()
def plain(key): return LINES[key].replace("|", "")
TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
def say_num(n):
    """1250 -> 'one thousand two hundred fifty', so a transcript's digits match the spoken script"""
    if n <= 20: return NUM[n]
    if n < 100: return TENS[n // 10 - 2] + (" " + NUM[n % 10] if n % 10 else "")
    for size, name in ((10**9, "billion"), (10**6, "million"), (1000, "thousand"), (100, "hundred")):
        if n >= size: return say_num(n // size) + " " + name + (" " + say_num(n % size) if n % size else "")
def _num(m):
    a, _, b = m[0].replace(",", "").partition("."); return " " + say_num(int(a)) + (" point " + " ".join(NUM[int(d)] for d in b) if b else "") + " "
def words(s):
    s = s.lower().replace("’", "'").replace("@", " at ").replace("%", " percent ").replace("&", " and ")
    return re.findall(r"[a-z']+", re.sub(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?", _num, s))
def cue_words(key):
    """(number of words, index of the first word after each |)"""
    p = LINES[key].split("|"); return len(words(plain(key))), [len(words(" ".join(p[:i]))) for i in range(1, len(p))]
