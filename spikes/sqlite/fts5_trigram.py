"""FTS5 trigram Chinese search check (PRD §3.1, §9)."""
import sqlite3
print("python sqlite3 lib version:", sqlite3.sqlite_version, "(need >= 3.34 for trigram)")
db = sqlite3.connect(":memory:")
db.execute("CREATE VIRTUAL TABLE dm USING fts5(content, tokenize='trigram')")
rows = ["这个视频太好看了", "前方高能预警！！！", "哈哈哈哈哈", "UP主辛苦了", "awsl 我死了",
        "第一次看到这么好的翻唱", "高能", "好", "BGM 是什么", "bgm叫什么名字"]
db.executemany("INSERT INTO dm(content) VALUES (?)", [(r,) for r in rows])
def q(sql, *a):
    try:
        return [r[0] for r in db.execute(sql, a)]
    except Exception as e:
        return f"ERROR {e}"
tests = [
    ("MATCH 3字 '高能预'", "SELECT content FROM dm WHERE dm MATCH ?", '"高能预"'),
    ("MATCH 4字 '前方高能'", "SELECT content FROM dm WHERE dm MATCH ?", '"前方高能"'),
    ("MATCH 2字 '高能' (<3 chars)", "SELECT content FROM dm WHERE dm MATCH ?", '"高能"'),
    ("LIKE 2字 '%高能%' (trigram LIKE)", "SELECT content FROM dm WHERE content LIKE ?", '%高能%'),
    ("LIKE 1字 '%好%'", "SELECT content FROM dm WHERE content LIKE ?", '%好%'),
    ("MATCH case-insensitive 'bgm'", "SELECT content FROM dm WHERE dm MATCH ?", '"bgm"'),
    ("MATCH AND '好看 OR 翻唱' (2字词)", "SELECT content FROM dm WHERE dm MATCH ?", '"好看了" OR "翻唱"'),
]
for name, sql, arg in tests:
    print(f"{name:40s} -> {q(sql, arg)}")
print("EXPLAIN LIKE uses fts index:", [r[3] for r in db.execute("EXPLAIN QUERY PLAN SELECT content FROM dm WHERE content LIKE '%高能%'")])
print("EXPLAIN LIKE 3字 uses fts index:", [r[3] for r in db.execute("EXPLAIN QUERY PLAN SELECT content FROM dm WHERE content LIKE '%前方高%'")])
