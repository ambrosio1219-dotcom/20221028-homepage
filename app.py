# -*- coding: utf-8 -*-
"""
기타 전시관 (Guitar Gallery) - 중간고사 과제
Flask + SQLite 로 만든 전시 형태의 홈페이지

실행 방법
    pip install flask
    python app.py
    브라우저에서 http://127.0.0.1:5000 접속
"""

import json
import os
import re
import sqlite3
from datetime import date
from functools import wraps

from flask import (Flask, Response, abort, flash, g, redirect, render_template,
                   request, send_from_directory, session, url_for)
from markupsafe import Markup, escape
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
# Vercel 서버는 /tmp 에만 파일을 쓸 수 있다. 그곳의 DB는 서버가 다시 켜지면 비워진다.
if os.environ.get("VERCEL"):
    DB_PATH = "/tmp/gallery.db"
else:
    DB_PATH = os.path.join(BASE_DIR, "gallery.db")

# Vercel 에 연결한 Neon(Postgres) 주소. 이 값이 있으면 SQLite 대신 Postgres 를 쓴다.
# Vercel 은 서버를 여러 대 띄우는데 /tmp 의 SQLite 는 서버마다 따로라서,
# 글을 쓴 서버와 목록을 보여 주는 서버가 다르면 글이 사라진 것처럼 보였다.
DATABASE_URL = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")

# 화면 파일(html)은 Flask 기본 위치인 templates 폴더에 둔다.
# static 폴더는 쓰지 않고, 아래 assets() 로 css·js·img·audio 네 폴더만 주소로 열어 준다.
app = Flask(__name__, static_folder=None)
# 세션(로그인 상태)을 암호화하는 열쇠. 실제 서비스라면 외부에 노출하면 안 된다.
app.secret_key = "midterm-guitar-gallery-secret-key"


# 맨 위 폴더를 통째로 열면 app.py 나 gallery.db 까지 내려받을 수 있으므로 정해 둔 폴더만 연다
# (apps 폴더는 라운지에 걸어 둔 작은 앱 네 개)
@app.route("/<any(css, js, img, audio, apps):folder>/<path:filename>")
def assets(folder, filename):
    # 사전비의 단어 목록(words.js)은 4MB 가 넘어서, 한 번 받으면 하루 동안 다시 받지 않게 한다
    max_age = 86400 if filename.endswith("words.js") else None
    return send_from_directory(os.path.join(BASE_DIR, folder), filename, max_age=max_age)


# 버스 앱의 공공데이터포털 인증키.
# 키가 든 파일(apps/bus/js/config.js)은 깃허브에 올리지 않으므로,
# 배포 서버(Vercel)에서는 환경 변수 BUS_API_KEY 에 넣어 둔 키로 같은 내용을 만들어 준다.
@app.route("/apps/bus/js/config.js")
def bus_config():
    key = os.environ.get("BUS_API_KEY", "").strip()
    if not key and os.path.exists(os.path.join(BASE_DIR, "apps", "bus", "js", "config.js")):
        return send_from_directory(os.path.join(BASE_DIR, "apps", "bus", "js"), "config.js", max_age=0)
    body = "window.BUS_API_KEY = %s;\n" % json.dumps(key)
    return Response(body, mimetype="text/javascript", headers={"Cache-Control": "no-store"})


# ------------------------------------------------------------------
# 데이터베이스
# ------------------------------------------------------------------
class PgRow(dict):
    """sqlite3.Row 처럼 row["이름"] 과 row[0] 둘 다 되게 한다."""
    def __getitem__(self, key):
        if isinstance(key, int):
            return list(self.values())[key]
        return dict.__getitem__(self, key)


def _pg_row_factory(cursor):
    names = [c.name for c in cursor.description or []]
    return lambda values: PgRow(zip(names, values))


class PgResult:
    """db.execute() 의 결과. SQLite 커서처럼 fetchone, fetchall, lastrowid 를 쓴다."""
    def __init__(self, cursor, lastrowid=None):
        self.cursor = cursor
        self.lastrowid = lastrowid

    def fetchone(self):
        return self.cursor.fetchone()

    def fetchall(self):
        return self.cursor.fetchall()


class PgDB:
    """Postgres 연결을 sqlite3 연결처럼 쓸 수 있게 감싼다.
    덕분에 아래 화면 코드의 SQL("... WHERE id = ?")은 SQLite 와 똑같이 쓴다."""
    # 한국 시간(UTC+9). 시간대 이름 대신 +09:00 으로 적어 시간대 자료가 없는 서버에서도 동작한다.
    SEOUL_NOW = "(to_char(now() AT TIME ZONE INTERVAL '+09:00', 'YYYY-MM-DD HH24:MI:SS'))"

    def __init__(self, url):
        import psycopg      # 내 컴퓨터(SQLite)에서는 설치하지 않아도 되게 여기서 불러온다
        # prepare_threshold=None: Neon 의 연결 공유(PgBouncer)와 충돌하지 않게 미리 준비된 문장을 쓰지 않는다
        self.conn = psycopg.connect(url, row_factory=_pg_row_factory, prepare_threshold=None)

    def execute(self, sql, params=()):
        sql = sql.replace("?", "%s")
        if sql.lstrip().upper().startswith("INSERT"):
            # SQLite 의 cur.lastrowid 대신 새 번호를 돌려받는다
            cur = self.conn.execute(sql + " RETURNING id", params)
            return PgResult(cur, cur.fetchone()["id"])
        return PgResult(self.conn.execute(sql, params))

    def executemany(self, sql, seq):
        with self.conn.cursor() as cur:
            cur.executemany(sql.replace("?", "%s"), seq)

    def executescript(self, script):
        # 표 만드는 SQL 을 Postgres 문법으로 바꿔서 한 문장씩 실행한다
        script = (script.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "SERIAL PRIMARY KEY")
                        .replace("(datetime('now', 'localtime'))", self.SEOUL_NOW))
        for stmt in script.split(";"):
            if stmt.strip():
                self.conn.execute(stmt)

    def commit(self):
        self.conn.commit()

    def close(self):
        self.conn.close()


def connect():
    """Postgres 주소가 있으면 Postgres, 없으면 SQLite 파일에 연결한다."""
    if DATABASE_URL:
        return PgDB(DATABASE_URL)
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row      # 컬럼 이름으로 꺼내 쓰기 위해
    return db


def get_db():
    """요청 한 번에 연결 하나만 쓰도록 g 객체에 담아 둔다."""
    if "db" not in g:
        g.db = connect()
    return g.db


@app.teardown_appcontext
def close_db(error):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    """표가 없으면 만들고, 전시할 기타 자료가 비어 있으면 채워 넣는다."""
    db = connect()
    db.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            userid    TEXT NOT NULL UNIQUE,
            nickname  TEXT NOT NULL,
            password  TEXT NOT NULL,
            created   TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS guitars (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            name      TEXT NOT NULL,
            brand     TEXT NOT NULL,
            year      TEXT NOT NULL,
            category  TEXT NOT NULL,
            tagline   TEXT NOT NULL,
            image     TEXT NOT NULL,
            summary   TEXT NOT NULL,
            features  TEXT NOT NULL,   -- 줄바꿈으로 구분한 특징 목록
            specs     TEXT NOT NULL    -- "항목|내용" 을 줄바꿈으로 구분
        );

        CREATE TABLE IF NOT EXISTS posts (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id   INTEGER NOT NULL,
            title     TEXT NOT NULL,
            content   TEXT NOT NULL,
            views     INTEGER NOT NULL DEFAULT 0,
            created   TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (user_id) REFERENCES users (id)
        );

        CREATE TABLE IF NOT EXISTS comments (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            post_id   INTEGER NOT NULL,
            user_id   INTEGER NOT NULL,
            content   TEXT NOT NULL,
            created   TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (post_id) REFERENCES posts (id),
            FOREIGN KEY (user_id) REFERENCES users (id)
        );
    """)

    # 전시 자료는 사용자가 쓰는 데이터가 아니므로 켤 때마다 GUITAR_SEED 내용으로 새로 채운다.
    # (app.py 의 전시 자료를 고치고 다시 실행하면 바로 반영된다. 회원·게시글은 그대로 남는다.)
    if DATABASE_URL:
        db.execute("TRUNCATE guitars RESTART IDENTITY")     # 비우고 번호도 1부터
    else:
        db.execute("DELETE FROM guitars")
        db.execute("DELETE FROM sqlite_sequence WHERE name = 'guitars'")
    db.executemany("""
        INSERT INTO guitars (name, brand, year, category, tagline, image, summary, features, specs)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, GUITAR_SEED)
    db.commit()
    db.close()


def _g(brand, n):
    return "/img/guitars/%s-%d.jpg" % (brand, n)


def _b(brand, n):
    return "/img/basses/%s-%d.jpg" % (brand, n)


# 전시할 기타·베이스 자료 (사진은 사용자가 준비한 뮤직포스 매장 사진을 잘라 쓴 것, 모두 366x446)
# 순서: PRS 5대 → Fender 5대 → Gibson 5대 → 베이스: Fender 5대 → Fodera 5대 → Lakland 5대.
# category 칸에는 전시실 이름을 넣어 묶는다 (기타는 브랜드 이름, 펜더 베이스는 'Fender Bass').
# 베이스는 사진으로 확인되는 것(줄 수, 픽업, 지판, 색)만 적고, 사진으로 알 수 없는 모델 번호나 몸통 나무는 적지 않았다.
GUITAR_SEED = [
    # ---------------- PRS ----------------
    (
        "커스텀 24 · 파이어 레드 버스트", "PRS", "1985", "PRS",
        "불꽃처럼 번지는 붉은 무늬",
        _g("prs", 1),
        "PRS를 대표하는 커스텀 24 계열의 기타다. 마호가니 몸통 위에 얹은 메이플 상판의 호랑이 무늬가 "
        "가운데의 붉은빛에서 가장자리의 검은빛으로 번지며 불꽃처럼 타오르는 모습을 만든다. "
        "24프렛까지 손이 닿는 넉넉한 지판과 험버커 두 개로 맑은 소리부터 묵직한 소리까지 두루 낸다.",
        "가장자리로 갈수록 어두워지는 파이어 레드 버스트\n결이 또렷한 플레임 메이플 상판\n24프렛 지판과 새 모양 자개 장식\n음을 흔드는 PRS 트레몰로 브리지",
        "바디|마호가니 + 메이플 탑\n넥|마호가니\n픽업|험버커 2개\n스케일|25인치\n프렛 수|24",
    ),
    (
        "커스텀 24 · 차콜 버스트", "PRS", "1985", "PRS",
        "숯처럼 가라앉은 검은 결",
        _g("prs", 2),
        "같은 커스텀 24 계열이지만 색을 검은 숯빛으로 눌러 담아 전혀 다른 인상을 준다. "
        "어두운 바탕 사이로 메이플의 물결무늬가 은빛으로 비쳐 나와, 보는 각도에 따라 결이 살아나고 가라앉는다. "
        "화려한 색 대신 나무결 자체를 보여 주고 싶을 때 고르는 색이다.",
        "검은빛 사이로 은은하게 비치는 플레임 무늬\n크림색 픽업 테두리로 준 대비\n24프렛 지판과 새 모양 자개 장식\n볼륨·톤 두 개로 정리한 단순한 조작부",
        "바디|마호가니 + 메이플 탑\n넥|마호가니\n픽업|험버커 2개\n스케일|25인치\n프렛 수|24",
    ),
    (
        "커스텀 24 · 파이어 레드", "PRS", "1985", "PRS",
        "가운데가 가장 밝게 타오르는 붉은빛",
        _g("prs", 3),
        "1번 전시물과 같은 붉은 계열이지만 가운데의 주황빛이 더 넓게 퍼져 한층 밝고 뜨거운 느낌이다. "
        "같은 모델이라도 나무 한 장마다 무늬가 달라서 두 대를 나란히 놓으면 결의 차이가 뚜렷하게 보인다. "
        "PRS가 상판 나무를 고르는 데 공을 들이는 이유를 보여 주는 한 쌍이다.",
        "넓게 퍼진 주황빛 중심부\n촘촘하고 굵은 플레임 결\n1번 전시물과 견주어 보는 나무 한 장의 차이\n24프렛 지판과 트레몰로 브리지",
        "바디|마호가니 + 메이플 탑\n넥|마호가니\n픽업|험버커 2개\n스케일|25인치\n프렛 수|24",
    ),
    (
        "퀼트 탑 · 차콜 그레이", "PRS", "1985", "PRS",
        "구름이 겹친 듯한 퀼트 무늬",
        _g("prs", 4),
        "메이플 중에서도 물결이 아니라 솜이불을 누빈 듯 둥글게 부풀어 오르는 '퀼트' 무늬를 쓴 기타다. "
        "회색으로 물들여 무늬의 입체감을 더 강하게 살렸고, 몸통 둘레는 칠하지 않은 나무색 테두리를 남겨 "
        "윤곽이 또렷하게 떠오른다. 뿔 안쪽까지 드러난 나무색이 포인트다.",
        "둥글게 부풀어 오르는 퀼트 메이플 상판\n칠하지 않고 남긴 나무색 테두리\n여러 갈래로 소리를 나누는 소형 스위치\n회색 착색으로 강조한 무늬의 입체감",
        "바디|마호가니 + 퀼트 메이플 탑\n넥|마호가니\n픽업|험버커 2개\n스케일|25인치\n마감|차콜 그레이",
    ),
    (
        "퀼트 탑 · 그레이 블랙", "PRS", "1985", "PRS",
        "가장 짙은 그림자를 입은 퀼트",
        _g("prs", 5),
        "4번 전시물과 같은 퀼트 상판을 한층 더 어둡게 물들였다. 색이 짙어질수록 무늬의 볼록한 부분만 빛을 받아 "
        "떠올라서 마치 물속을 들여다보는 듯한 깊이가 생긴다. 조명 아래에서 천천히 돌려 보며 감상하기 좋은 기타다.",
        "검게 가라앉힌 퀼트 무늬\n빛을 받으면 떠오르는 볼록한 결\n나무색 테두리와 뿔 안쪽의 대비\n4번 전시물과 짝을 이루는 색 변주",
        "바디|마호가니 + 퀼트 메이플 탑\n넥|마호가니\n픽업|험버커 2개\n스케일|25인치\n마감|그레이 블랙",
    ),

    # ---------------- Fender ----------------
    (
        "스트라토캐스터 HSS · 화이트", "Fender", "1954", "Fender",
        "흰 몸통에 거북 등껍질 무늬",
        _g("fender", 1),
        "흰 몸통 위에 거북 등껍질 무늬의 픽가드를 얹어 오래된 멋과 깔끔함을 함께 담았다. "
        "앞쪽 두 자리는 맑은 싱글코일, 브리지 쪽은 굵은 험버커를 단 HSS 구성이라 "
        "펜더 특유의 찰랑이는 소리와 록에 어울리는 두꺼운 소리를 한 대로 오갈 수 있다.",
        "싱글코일 2개 + 험버커 1개의 HSS 구성\n토터스 쉘(거북 등껍질) 픽가드\n몸에 맞춰 깎은 콘투어 바디\n음을 흔드는 트레몰로 브리지",
        "바디|앨더\n넥|메이플\n지판|로즈우드\n픽업|싱글코일 2 + 험버커 1\n스케일|25.5인치",
    ),
    (
        "텔레캐스터 · 화이트", "Fender", "1951", "Fender",
        "가장 단순해서 가장 오래 남은 모양",
        _g("fender", 2),
        "펜더가 처음 대량 생산한 일렉트릭 기타의 모양을 그대로 잇는 텔레캐스터다. "
        "판판한 몸통, 픽업 두 개, 줄이 몸통을 뚫고 지나가는 브리지까지 꼭 필요한 것만 남겼다. "
        "흰 몸통과 거북 등껍질 픽가드의 조합은 단정하면서도 존재감이 있다.",
        "군더더기 없이 판판한 싱글컷 몸통\n줄이 몸통을 관통하는 브리지\n쨍하게 튀어나오는 브리지 픽업 소리\n흰 몸통 + 토터스 쉘 픽가드",
        "바디|앨더\n넥|메이플\n지판|로즈우드\n픽업|싱글코일 2개\n스케일|25.5인치",
    ),
    (
        "빈테라 II 60s 텔레캐스터 · 버건디 미스트", "Fender", "1951", "Fender",
        "1960년대를 다시 꺼내 온 금속빛 분홍",
        _g("fender", 3),
        "펜더의 빈테라 II 시리즈는 특정 시대의 기타를 그 시절 방식대로 다시 만드는 라인이다. "
        "이 모델은 1960년대 텔레캐스터를 옮겨 왔고, 그 시절 자동차 도장에서 따온 금속빛 버건디 미스트 색을 입혔다. "
        "민트색 픽가드와 로즈우드 지판이 색을 차분하게 받쳐 준다.",
        "1960년대 사양을 되살린 빈테라 II 시리즈\n자동차 도장에서 온 메탈릭 버건디 미스트\n민트 그린 픽가드\n둥글게 휜 빈티지 지판",
        "바디|앨더\n넥|메이플\n지판|로즈우드\n픽업|빈티지 싱글코일 2개\n시리즈|Vintera II",
    ),
    (
        "플레이어 II 텔레캐스터 · 3톤 선버스트", "Fender", "1951", "Fender",
        "가장 교과서적인 텔레캐스터",
        _g("fender", 4),
        "노랑에서 빨강, 검정으로 번지는 3톤 선버스트에 검은 픽가드, 메이플 지판을 더한 정통 조합이다. "
        "플레이어 II 시리즈는 연주하기 편한 현대식 넥과 지판을 써서 처음 일렉트릭 기타를 잡는 사람에게도 잘 맞는다. "
        "텔레캐스터를 떠올리면 많은 사람이 그리는 바로 그 모습이다.",
        "노랑·빨강·검정으로 번지는 3톤 선버스트\n검은 픽가드와 밝은 메이플 지판\n손에 편한 현대식 넥\n입문자부터 무대까지 쓰는 플레이어 II 라인",
        "바디|앨더\n넥|메이플\n지판|메이플\n픽업|싱글코일 2개\n시리즈|Player II",
    ),
    (
        "플레이어 II 스트라토캐스터 HSS · 레드", "Fender", "1954", "Fender",
        "나무결이 비치는 붉은 스트라토",
        _g("fender", 5),
        "속이 살짝 비치는 붉은 칠 아래로 나무결이 드러나는 스트라토캐스터다. "
        "크림색 픽업과 노브, 흰 픽가드가 붉은 몸통과 선명하게 대비된다. "
        "브리지 쪽 험버커 덕분에 맑은 소리와 힘 있는 소리를 모두 낸다.",
        "나무결이 비치는 반투명 레드 마감\n크림색 픽업·노브와 흰 픽가드\n싱글코일 2 + 험버커 1의 HSS 구성\n메이플 지판의 밝은 인상",
        "바디|앨더\n넥|메이플\n지판|메이플\n픽업|싱글코일 2 + 험버커 1\n시리즈|Player II",
    ),

    # ---------------- Gibson ----------------
    (
        "ES-335 · 빈티지 버스트", "Gibson", "1958", "Gibson",
        "속은 비었지만 가운데는 꽉 찬 몸통",
        _g("gibson", 1),
        "몸통 양옆은 비워 두고 가운데에만 단단한 나무 기둥을 넣은 '세미할로우' 구조의 기타다. "
        "속이 빈 기타의 따뜻한 울림과 꽉 찬 기타의 또렷함을 함께 갖추어 재즈, 블루스, 록을 가리지 않는다. "
        "몸통에 뚫린 f자 모양 구멍이 상징이다.",
        "가운데에 나무 기둥을 넣은 세미할로우 구조\n바이올린을 닮은 f자 울림구멍\n따뜻하면서도 또렷한 소리\n뿔이 둥근 더블 컷어웨이",
        "바디|메이플, 세미할로우\n넥|마호가니\n지판|로즈우드\n픽업|험버커 2개\n스케일|24.75인치",
    ),
    (
        "레스폴 커스텀 · 에보니", "Gibson", "1954", "Gibson",
        "검은 몸통에 금빛 장식, '블랙 뷰티'",
        _g("gibson", 2),
        "레스폴 가운데 가장 격식을 갖춘 모델로, 검은 몸통에 금도금 부품과 여러 겹의 흰 테두리를 둘러 "
        "'블랙 뷰티'라는 별명으로 불린다. 흑단 지판에 네모난 자개를 박아 무대 조명 아래에서 특히 돋보인다.",
        "검은 에보니 마감과 금도금 부품\n몸통을 여러 겹으로 두른 흰 바인딩\n흑단 지판과 네모난 자개 장식\n'블랙 뷰티'라는 별명",
        "바디|마호가니 + 메이플 탑\n넥|마호가니\n지판|흑단\n픽업|험버커 2개\n하드웨어|금도금",
    ),
    (
        "레스폴 스탠다드 P-90 · 토바코 버스트", "Gibson", "1952", "Gibson",
        "험버커 이전의 레스폴 소리",
        _g("gibson", 3),
        "레스폴이 처음 나왔을 때 달려 있던 P-90 픽업을 그대로 쓴 모델이다. "
        "크림색 비누 모양 픽업 두 개가 험버커보다 거칠고 생기 있는 소리를 낸다. "
        "담뱃잎처럼 짙은 갈색에서 호박빛으로 번지는 토바코 버스트가 오래된 멋을 더한다.",
        "크림색 P-90 픽업 2개\n험버커보다 거칠고 생기 있는 소리\n짙은 갈색에서 호박빛으로 번지는 토바코 버스트\n크림색 픽가드와 금빛 노브",
        "바디|마호가니 + 메이플 탑\n넥|마호가니\n지판|로즈우드\n픽업|P-90 2개\n스케일|24.75인치",
    ),
    (
        "레스폴 스탠다드 · 버스트", "Gibson", "1952", "Gibson",
        "가장 많은 무대에 오른 레스폴",
        _g("gibson", 4),
        "험버커 두 개를 단, 가장 익숙한 모습의 레스폴 스탠다드다. "
        "마호가니 몸통과 메이플 상판이 만드는 두껍고 길게 이어지는 소리는 하드록의 기준이 되었다. "
        "3번 전시물과 나란히 보면 픽업 하나로 생김새와 소리가 얼마나 달라지는지 알 수 있다.",
        "두툼한 험버커 픽업 2개\n길게 이어지는 서스테인\n짙은 테두리에서 밝은 가운데로 번지는 버스트\n3번(P-90)과 견주어 보는 픽업의 차이",
        "바디|마호가니 + 메이플 탑\n넥|마호가니\n지판|로즈우드\n픽업|험버커 2개\n스케일|24.75인치",
    ),
    (
        "레스폴 스페셜 · TV 옐로우", "Gibson", "1955", "Gibson",
        "흑백 TV에서 잘 보이라고 칠한 노랑",
        _g("gibson", 5),
        "상판 없이 마호가니 한 덩어리로 만든 몸통에 P-90 두 개와 단순한 브리지를 단 실속형 레스폴이다. "
        "'TV 옐로우'라는 색 이름은 흑백 텔레비전 시절 화면에서 흰색보다 덜 번쩍이고 잘 보이도록 고른 색이라는 데서 왔다. "
        "가볍고 거친 소리로 펑크와 록 밴드들이 즐겨 썼다.",
        "상판 없이 마호가니 한 덩어리로 만든 몸통\nP-90 픽업 2개의 거친 소리\n줄을 감아 거는 단순한 랩어라운드 브리지\n흑백 TV 시절에서 온 'TV 옐로우'",
        "바디|마호가니\n넥|마호가니\n지판|로즈우드\n픽업|P-90 2개\n브리지|랩어라운드",
    ),
    # ================ 베이스 ================
    # ---------------- Fender Bass ----------------
    (
        "프레시전 베이스 · 레드", "Fender", "1951", "Fender Bass",
        "모든 일렉트릭 베이스의 기준이 된 모양",
        _b("fender", 1),
        "1951년 펜더가 처음 내놓은 일렉트릭 베이스, 프레시전 베이스다. 커다란 콘트라베이스 대신 기타처럼 메고 칠 수 있게 만들었고, "
        "프렛이 있어 음을 정확하게 짚는다는 뜻으로 이름을 지었다. 이 베이스는 1957년에 바뀐 모습으로, 둘로 나뉜 스플릿 코일 픽업에 "
        "1960년대식 로즈우드 지판과 거북 등껍질 무늬 픽가드를 더했다.",
        "줄 두 개씩 나누어 맡는 스플릿 코일 픽업\n거북 등껍질 무늬(토터스 쉘) 픽가드\n짙은 로즈우드 지판\n선명한 붉은 마감",
        "줄 수|4현\n픽업|스플릿 코일 1개\n지판|로즈우드\n픽가드|토터스 쉘\n스케일|34인치",
    ),
    (
        "프레시전 베이스 · 골드", "Fender", "1951", "Fender Bass",
        "금빛 몸통에 크롬 덮개",
        _b("fender", 2),
        "1번 전시물과 같은 1960년대식 프레시전 베이스에 금빛 칠을 입혔다. 픽업과 브리지를 크롬 덮개로 가리고 줄 옆에 손가락 받침을 단 "
        "옛날식 차림이라 한층 고전적으로 보인다. 몸통 가장자리의 칠이 닳아 속이 드러난 자리가 오래 연주된 악기 같은 멋을 낸다.",
        "픽업과 브리지를 덮은 크롬 덮개\n줄 옆의 손가락 받침(핑거 레스트)\n토터스 쉘 픽가드와 로즈우드 지판\n칠이 닳아 속이 드러난 몸통 가장자리",
        "줄 수|4현\n픽업|스플릿 코일 1개 (덮개 아래)\n지판|로즈우드\n마감|골드\n스케일|34인치",
    ),
    (
        "초기형 프레시전 베이스 · 블론드", "Fender", "1951", "Fender Bass",
        "세상에 처음 나온 일렉트릭 베이스의 얼굴",
        _b("fender", 3),
        "1951년 처음 나온 프레시전 베이스의 모습을 따른 베이스다. 픽업은 싱글코일 하나뿐이고, 넥은 메이플 한 덩어리로 지판까지 만들었다. "
        "크림빛 블론드 칠과 흰 픽가드, 픽업과 브리지를 덮은 크롬 덮개가 1950년대 베이스의 차림을 보여 준다.",
        "싱글코일 픽업 하나\n넥과 한 몸인 메이플 지판\n픽업과 브리지를 덮은 크롬 덮개\n줄 옆의 손가락 받침(핑거 레스트)",
        "줄 수|4현\n픽업|싱글코일 1개\n지판|메이플\n마감|블론드\n스케일|34인치",
    ),
    (
        "초기형 프레시전 베이스 · 블랙", "Fender", "1951", "Fender Bass",
        "검은 몸통에 흰 픽가드",
        _b("fender", 4),
        "3번 전시물과 같은 초기형 프레시전 베이스를 검게 칠했다. 검은 몸통 위의 흰 픽가드와 밝은 메이플 넥이 또렷하게 대비되어, "
        "같은 모양이라도 훨씬 단단한 인상을 준다. 몸통 곳곳의 잔 흠집이 칠 아래 쌓인 시간을 느끼게 한다.",
        "검은 몸통과 흰 픽가드의 대비\n싱글코일 픽업 하나\n메이플 지판과 검은 점 표시\n크롬 덮개와 손가락 받침",
        "줄 수|4현\n픽업|싱글코일 1개\n지판|메이플\n마감|블랙\n스케일|34인치",
    ),
    (
        "초기형 프레시전 베이스 · 2톤 선버스트", "Fender", "1951", "Fender Bass",
        "호박빛에서 짙은 갈색으로",
        _b("fender", 5),
        "가운데의 호박빛에서 가장자리의 짙은 갈색으로 번지는 2톤 선버스트를 입혔다. 펜더는 1954년부터 프레시전 베이스에 이 색을 쓰기 시작했다. "
        "3·4번 전시물과 나란히 보면 같은 모양이 색 하나로 얼마나 달라 보이는지 알 수 있다.",
        "호박빛에서 짙은 갈색으로 번지는 2톤 선버스트\n흰 픽가드와 크롬 덮개\n싱글코일 픽업 하나\n3·4번과 견주어 보는 색의 차이",
        "줄 수|4현\n픽업|싱글코일 1개\n지판|메이플\n마감|2톤 선버스트\n스케일|34인치",
    ),

    # ---------------- Fodera ----------------
    (
        "5현 베이스 · 주홍빛 버얼", "Fodera", "1983", "Fodera",
        "나무의 혹에서 피어난 소용돌이",
        _b("fodera", 1),
        "포데라는 뉴욕 브루클린에서 베이스를 한 대씩 손으로 만드는 공방이다. 이 베이스는 나무 혹(버얼)에서 얻은 주홍빛 판을 몸통에 얹고, "
        "픽업 덮개까지 같은 나무로 만들어 무늬가 끊기지 않게 했다. 줄 아래로 밝은 넥 나무가 브리지까지 이어져, "
        "넥이 몸통 끝까지 한 줄기로 뻗은 넥 스루 구조임을 보여 준다.",
        "주홍빛으로 소용돌이치는 버얼 상판\n몸통과 같은 나무로 만든 픽업 덮개\n브리지까지 이어진 넥(넥 스루)\n낮은 B줄을 더한 5현과 흑단 지판",
        "줄 수|5현\n픽업|험버커 2개\n지판|흑단\n상판|버얼\n브리지|검은색",
    ),
    (
        "5현 베이스 · 크림 버얼", "Fodera", "1983", "Fodera",
        "같은 무늬가 다시 나오지 않는 나무",
        _b("fodera", 2),
        "1번 전시물과 같은 몸통 모양에 밝은 크림색 버얼을 얹었다. 짙은 갈색 얼룩이 물감처럼 번진 무늬는 나무 혹마다 달라서, "
        "같은 모델이라도 똑같은 무늬는 다시 나오지 않는다. 픽업 덮개도 상판과 같은 나무로 맞추고, 흑단 지판과 검은 브리지로 차분하게 정리했다.",
        "물감처럼 번진 크림색 버얼 상판\n상판과 같은 나무로 만든 픽업 덮개\n흑단 지판과 검은 브리지\n1번과 견주어 보는 버얼 무늬의 차이",
        "줄 수|5현\n픽업|험버커 2개\n지판|흑단\n상판|버얼\n브리지|검은색",
    ),
    (
        "5현 베이스 · 버얼과 메이플 지판", "Fodera", "1983", "Fodera",
        "점박이 무늬 위의 금빛 부품",
        _b("fodera", 3),
        "3·4·5번 전시물은 위쪽 뿔이 길게 뻗은 다른 몸통 모양이다. 크림색 바탕에 갈색 점이 모여 있는 버얼 상판과 밝은 메이플 지판, "
        "금빛 브리지가 어울려 화사한 인상을 준다. 검은 소프바 픽업 두 개가 밝은 몸통 위에서 또렷하게 대비된다.",
        "갈색 점이 모인 버얼 상판\n밝은 메이플 지판\n금빛 브리지\n검은 소프바 픽업 2개",
        "줄 수|5현\n픽업|소프바 2개\n지판|메이플\n상판|버얼\n하드웨어|금색",
    ),
    (
        "5현 베이스 · 버얼과 갈색 지판", "Fodera", "1983", "Fodera",
        "지판 하나로 바뀌는 인상",
        _b("fodera", 4),
        "3번 전시물과 같은 몸통과 버얼 상판에, 결이 줄진 갈색 나무 지판을 달았다. 밝은 메이플 지판을 단 3번과 나란히 보면 "
        "지판 색 하나로 악기 전체의 인상이 차분해지는 것을 알 수 있다. 금빛 브리지와 검은 소프바 픽업은 3번과 같다.",
        "갈색 점이 모인 버얼 상판\n결이 줄진 갈색 나무 지판\n금빛 브리지\n3번과 견주어 보는 지판 색의 차이",
        "줄 수|5현\n픽업|소프바 2개\n지판|갈색 나무\n상판|버얼\n하드웨어|금색",
    ),
    (
        "5현 베이스 · 물결무늬 브라운", "Fodera", "1983", "Fodera",
        "초콜릿빛 나무에 촘촘한 물결",
        _b("fodera", 5),
        "3·4번 전시물과 같은 몸통에 짙은 갈색 나무를 얹었다. 결이 촘촘한 물결처럼 가로로 일렁여서, 보는 각도에 따라 줄무늬가 "
        "밝아졌다 어두워졌다 한다. 밝은 메이플 지판과 금빛 브리지가 짙은 몸통 위에서 환하게 떠오른다.",
        "가로로 일렁이는 물결무늬 갈색 상판\n밝은 메이플 지판\n금빛 브리지\n검은 소프바 픽업 2개",
        "줄 수|5현\n픽업|소프바 2개\n지판|메이플\n상판|물결무늬 갈색 나무\n하드웨어|금색",
    ),

    # ---------------- Lakland ----------------
    (
        "J 스타일 5현 · 3톤 선버스트", "Lakland", "1994", "Lakland",
        "재즈 베이스 모양에 한 줄을 더",
        _b("lakland", 1),
        "레이클랜드는 1994년 미국 시카고에서 세워진 베이스 회사로, 펜더의 옛 베이스 모양을 바탕으로 한 모델이 많다. "
        "이 베이스는 펜더 재즈 베이스처럼 허리가 비스듬한 몸통에 싱글코일 픽업 두 개를 달고, 낮은 B줄을 더해 다섯 줄로 만들었다. "
        "3톤 선버스트와 민트 그린 픽가드, 로즈우드 지판이 1960년대 재즈 베이스의 차림을 떠올리게 한다.",
        "재즈 베이스를 닮은 비스듬한 몸통\n싱글코일 픽업 2개\n낮은 B줄을 더한 5현\n레이클랜드 이름을 새긴 타원형 브리지",
        "줄 수|5현\n픽업|싱글코일 2개\n지판|로즈우드\n픽가드|민트 그린\n마감|3톤 선버스트",
    ),
    (
        "J 스타일 4현 · 내추럴", "Lakland", "1994", "Lakland",
        "나무결 위에 검은 픽가드",
        _b("lakland", 2),
        "색을 칠하지 않고 투명하게 마감해 굵은 나무결을 그대로 보여 주는 베이스다. 검은 픽가드와 검은 조작판, "
        "메이플 지판에 박은 검은 사각 표시가 밝은 나무색과 강하게 대비된다. 재즈 베이스처럼 싱글코일 픽업 두 개를 달았다.",
        "굵은 나무결이 보이는 내추럴 마감\n검은 픽가드와 검은 조작판\n메이플 지판에 박은 검은 사각 표시\n싱글코일 픽업 2개",
        "줄 수|4현\n픽업|싱글코일 2개\n지판|메이플\n픽가드|검정\n마감|내추럴",
    ),
    (
        "5현 베이스 · 내추럴", "Lakland", "1994", "Lakland",
        "레이클랜드만의 몸통 모양",
        _b("lakland", 3),
        "재즈 베이스를 닮은 다른 전시물과 달리, 위쪽 뿔이 길고 몸통이 둥근 레이클랜드 고유의 모양이다. "
        "픽가드 없이 나무결을 그대로 보여 주고, 넓적한 소프바 픽업 두 개와 여러 개의 노브로 소리를 폭넓게 다듬는다. "
        "다섯 줄이라 낮은 B음까지 낸다.",
        "레이클랜드 고유의 몸통 모양\n픽가드 없이 드러낸 나무결\n소프바 픽업 2개와 여러 개의 노브\n낮은 B줄을 더한 5현",
        "줄 수|5현\n픽업|소프바 2개\n지판|메이플\n픽가드|없음\n마감|내추럴",
    ),
    (
        "J 스타일 4현 · 코랄 레드", "Lakland", "1994", "Lakland",
        "산호빛 몸통의 닳은 가장자리",
        _b("lakland", 4),
        "산호처럼 밝은 붉은색 몸통에 거북 등껍질 무늬 픽가드를 얹었다. 몸통 가장자리와 아래쪽의 칠이 닳아 속이 드러나 있어, "
        "오래 무대를 다닌 악기 같은 멋을 낸다. 로즈우드 지판과 싱글코일 픽업 두 개를 단 재즈 베이스 모양이다.",
        "산호빛 코랄 레드 마감\n토터스 쉘 픽가드\n칠이 닳아 드러난 가장자리\n싱글코일 픽업 2개",
        "줄 수|4현\n픽업|싱글코일 2개\n지판|로즈우드\n픽가드|토터스 쉘\n마감|코랄 레드",
    ),
    (
        "J 스타일 4현 · 2톤 선버스트", "Lakland", "1994", "Lakland",
        "닳은 칠 사이로 보이는 시간",
        _b("lakland", 5),
        "호박빛 가운데에서 짙은 갈색 가장자리로 번지는 2톤 선버스트 베이스다. 몸통 가장자리의 칠이 넓게 닳아 나무가 드러나 있고, "
        "민트 그린 픽가드와 로즈우드 지판이 차분하게 어울린다. 4번 전시물과 함께 보면 같은 모양이 색과 닳은 정도에 따라 얼마나 달라 보이는지 알 수 있다.",
        "호박빛에서 짙은 갈색으로 번지는 2톤 선버스트\n넓게 닳아 나무가 드러난 가장자리\n민트 그린 픽가드와 로즈우드 지판\n싱글코일 픽업 2개",
        "줄 수|4현\n픽업|싱글코일 2개\n지판|로즈우드\n픽가드|민트 그린\n마감|2톤 선버스트",
    ),
]


# ------------------------------------------------------------------
# 로그인 도우미
# ------------------------------------------------------------------
def login_required(view):
    """로그인하지 않은 사람이 들어오면 로그인 화면으로 보낸다."""
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("user_id"):
            flash("로그인이 필요한 기능입니다.")
            return redirect(url_for("login", next=request.path))
        return view(*args, **kwargs)
    return wrapped


@app.before_request
def check_login_user():
    """쿠키 속 회원 번호가 DB의 같은 회원을 가리키는지 확인하고, 아니면 로그아웃시킨다.
    (DB를 바꾸면 예전 쿠키의 번호가 다른 사람을 가리켜, 남의 이름으로 글이 써질 수 있다)"""
    if "user_id" not in session or request.endpoint == "assets":
        return
    user = get_db().execute("SELECT userid FROM users WHERE id = ?", (session["user_id"],)).fetchone()
    if user is None or user["userid"] != session.get("userid"):
        session.clear()
        flash("로그인 정보가 바뀌어 로그아웃되었습니다. 다시 로그인해 주세요.")


@app.context_processor
def inject_user():
    """모든 화면에서 로그인한 사람의 별명을 쓸 수 있게 한다."""
    return {"login_user": session.get("nickname")}


# ------------------------------------------------------------------
# 전시관
# ------------------------------------------------------------------
@app.route("/")
def index():
    db = get_db()
    category = request.args.get("category", "전체")
    guitars = db.execute("SELECT * FROM guitars ORDER BY id").fetchall()

    # 브랜드별 전시실로 묶는다 (전시 자료에 넣은 순서 그대로)
    brands = []
    for g_row in guitars:
        if g_row["category"] not in brands:
            brands.append(g_row["category"])

    # 전시실 색은 그 방 악기를 만든 회사의 색 (Fender Bass 방도 Fender 파랑)
    accents = {g_row["category"]: g_row["brand"].lower() for g_row in guitars}

    rooms = []
    for b in brands:
        if category in ("전체", b):
            rooms.append({
                "brand": b,
                "accent": accents[b],
                "kind": "Bass" if b in BASS_ROOMS else "Guitar",
                "intro": BRAND_INTRO.get(b, ""),
                "items": [g_row for g_row in guitars if g_row["category"] == b],
            })

    # 오늘의 전시: 날짜가 바뀔 때마다 다음 전시물을 한 대씩 돌아가며 보여 준다
    featured = guitars[date.today().toordinal() % len(guitars)] if guitars else None

    # 최근 방명록 세 개 (메인에서 사이트가 살아 있는 느낌을 준다)
    recent_posts = db.execute("""
        SELECT p.id, p.title, p.content, p.created, u.nickname,
               (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count
        FROM posts p JOIN users u ON p.user_id = u.id
        ORDER BY p.id DESC LIMIT 3""").fetchall()

    return render_template("index.html", rooms=rooms, total=len(guitars),
                           categories=["전체"] + brands, current=category, accents=accents,
                           guitars=guitars, featured=featured,
                           featured_tone=tone_of(featured) if featured else None,
                           tones=[dict(TONES[k], id=k) for k in TONE_ORDER],
                           bass_tones=[dict(TONES[k], id=k) for k in BASS_TONE_ORDER],
                           recent_posts=recent_posts, lounge=LOUNGE)


BRAND_INTRO = {
    "PRS": "나무 한 장의 무늬를 작품처럼 다루는 미국 메릴랜드의 공방. 상판의 결을 보는 전시실입니다.",
    "Fender": "일렉트릭 기타와 베이스의 모양을 처음 정한 회사. 단순한 몸통에서 나오는 맑은 소리를 봅니다.",
    "Gibson": "마호가니와 메이플, 험버커로 두꺼운 소리를 만든 회사. 레스폴과 ES 계열을 모았습니다.",
    "Fender Bass": "1951년 펜더가 처음 내놓은 일렉트릭 베이스, 프레시전 베이스의 방. 초기형과 1957년 이후의 모습을 나란히 봅니다.",
    "Fodera": "뉴욕 브루클린에서 베이스를 한 대씩 손으로 만드는 공방. 나무 혹(버얼)의 무늬와 다섯 줄 베이스를 봅니다.",
    "Lakland": "펜더의 옛 베이스 모양을 바탕으로 베이스를 만드는 시카고의 회사. 재즈 베이스를 닮은 몸통과 타원형 브리지를 봅니다.",
}

# 베이스 전시실 (상세 화면에서 '이 베이스의 특징'처럼 부르고, 메인에서 Bass 로 표시한다)
BASS_ROOMS = {"Fender Bass", "Fodera", "Lakland"}


# ------------------------------------------------------------------
# 기타 소리 (녹음이 아니라 js/tone.js 가 브라우저에서 계산해 만든다)
# ------------------------------------------------------------------
# brand: 포인트 색을 따라갈 회사, feel: 한 줄 느낌, setup: 소리를 만든 장비,
# points: 들어 볼 점 (상세 화면에서 용어 말풍선이 붙는다)
TONES = {
    "strat": {
        "brand": "fender",
        "name": "스트라토캐스터",
        "feel": "유리잔을 두드린 듯 맑고 찰랑이는 소리",
        "setup": "브리지+미들 픽업 · 펜더 클린 앰프 · 스프링 리버브 · 트레몰로 암",
        "points": [
            "브리지와 미들 픽업을 함께 켜면 두 픽업의 소리가 일부 서로 지워져, 속이 빈 듯 '꽥' 하는 소리가 납니다. "
            "스트라토캐스터를 대표하는 소리입니다.",
            "화음을 한 줄씩 짚어 쳐도 음이 뭉치지 않고 하나하나 또렷하게 들립니다.",
            "마지막 화음에서 트레몰로 암을 살짝 흔들어 모든 음이 함께 물결칩니다.",
            "음 뒤에 남는 '찰방' 하는 울림은 앰프 안의 용수철이 만드는 스프링 리버브입니다.",
        ],
    },
    "tele": {
        "brand": "fender",
        "name": "텔레캐스터",
        "feel": "'깡' 하고 튀어 오르는 날카롭고 탄력 있는 소리",
        "setup": "브리지 픽업 · 컴프레서 · 살짝 찌그러지는 펜더 앰프 · 슬랩백 에코",
        "points": [
            "픽업이 브리지 바로 옆에 붙어 있어 저음은 가볍고, 줄을 튕기는 순간의 트왱이 크게 들립니다.",
            "처음 두 음은 한 줄만 벤딩으로 밀어 올려 페달 스틸 기타 소리를 흉내 냅니다.",
            "가운데는 줄을 튕기고 곧바로 막아 '칙칙' 끊어지게 치는 치킨 피킹입니다.",
            "모든 음 뒤에 0.1초쯤 늦게 한 번 더 들리는 짧은 메아리가 슬랩백입니다.",
        ],
    },
    "lespaul": {
        "brand": "gibson",
        "name": "레스폴",
        "feel": "두껍고 따뜻하며 길게 이어지는 소리",
        "setup": "브리지 험버커 · 마샬 크런치 앰프 · 4x12 스피커",
        "points": [
            "코일 두 개짜리 험버커라 날카로운 높은 소리가 깎이고, 가운데 음역이 두툼합니다.",
            "앞부분은 파워 코드와 팜 뮤트를 섞은 록 연주입니다. 앰프를 세게 키워 살짝 거칠게 찌그러뜨린 크런치 소리입니다.",
            "무거운 마호가니 몸통 덕분에 서스테인이 깁니다. 마지막에 벤딩한 음이 얼마나 오래 버티는지 끝까지 들어 보세요.",
        ],
    },
    "lespaul-p90": {
        "brand": "gibson",
        "name": "레스폴 (P-90)",
        "feel": "레스폴의 두께에 거친 입자를 더한 소리",
        "setup": "브리지 P-90 픽업 · 마샬 크런치 앰프 · 4x12 스피커",
        "points": [
            "코일이 하나인 P-90이라, 험버커를 단 레스폴보다 소리가 덜 다듬어져 굵고 거칠게 으르렁거립니다.",
            "P-90은 험버커보다 출력이 세서 같은 앰프에서도 더 많이 찌그러집니다.",
            "험버커를 단 다른 레스폴과 같은 가락을 칩니다. 번갈아 들으면 픽업 하나의 차이가 들립니다.",
        ],
    },
    "semi": {
        "brand": "gibson",
        "name": "세미할로우 (ES-335)",
        "feel": "둥글고 따뜻하며 공기가 섞인 듯한 소리",
        "setup": "넥 험버커 · 톤을 조금 내림 · 깨끗한 재즈 앰프 · 방 울림",
        "points": [
            "몸통 양옆이 비어 있는 세미할로우라 통기타처럼 공기가 함께 울리는 느낌이 섞입니다.",
            "넥 쪽 험버커에 노브로 톤을 조금 내려, 날카로운 소리를 걷어 낸 재즈·블루스 소리입니다.",
            "피크 대신 손가락으로 부드럽게 쳐서 음의 시작이 둥급니다.",
            "재즈에서 쓰는 풍성한 화음 두 개, 블루스 가락, 비브라토로 떨리는 긴 음 순서로 연주합니다.",
        ],
    },
    "prs": {
        "brand": "prs",
        "name": "PRS 커스텀 24",
        "feel": "또렷하면서도 매끄럽게 노래하는 요즘 소리",
        "setup": "브리지 험버커 · 하이게인 앰프 · 스테레오 딜레이 · 홀 리버브",
        "points": [
            "험버커지만 스케일이 깁슨보다 조금 길어(25인치) 소리가 더 팽팽하고 또렷합니다.",
            "하이게인으로 많이 찌그러뜨려도 팜 뮤트로 끊어 치는 저음이 뭉개지지 않고 단단합니다.",
            "24프렛까지 있어서 가장 가는 줄을 해머링으로 끝까지 올라간 뒤, 가장 높은 '미' 음까지 벤딩합니다.",
            "긴 음 뒤에서 왼쪽·오른쪽을 오가는 메아리는 딜레이입니다. 이어폰으로 들으면 더 잘 들립니다.",
        ],
    },
}

TONES.update({
    "pbass": {
        "brand": "fender",
        "name": "프레시전 베이스",
        "feel": "'둥' 하고 묵직하게 받쳐 주는 따뜻한 소리",
        "setup": "픽업 하나 · 손가락 연주 · 표면이 매끈한 줄 · 진공관 베이스 앰프",
        "points": [
            "픽업이 하나뿐이라 조절할 것은 적지만, 가운데 음역이 두툼해서 밴드 소리 속에서도 묻히지 않고 바닥을 받쳐 줍니다.",
            "1960년대 소울 음악처럼 손가락으로 튕기며, 화음의 음을 밟아 오르내리다 반음씩 걸어 다음 화음으로 넘어갑니다.",
            "높은 소리가 적고 음이 금방 사그라져 '둥' 하고 짧게 끊깁니다. 예전에는 브리지 덮개 안에 스펀지를 붙여 일부러 이렇게 끊었습니다.",
            "음 사이의 작은 '툭' 소리는 줄을 짚은 손의 힘을 빼고 튕긴 고스트 노트입니다.",
        ],
    },
    "jbass": {
        "brand": "lakland",
        "name": "재즈 베이스 모양",
        "feel": "'퉁 탁' 튀어 오르는 밝고 단단한 소리",
        "setup": "싱글코일 2개 함께 · 슬랩 연주 · 컴프레서 · 깨끗한 베이스 앰프",
        "points": [
            "브리지 쪽과 넥 쪽 싱글코일을 함께 켜면 가운데 음역이 살짝 비면서 낮은 소리와 높은 소리가 함께 살아납니다. 재즈 베이스 모양의 특징입니다.",
            "엄지로 낮은 줄을 때리는 '퉁'과 검지로 높은 줄을 잡아채는 '탁'이 번갈아 나오는 슬랩 연주입니다. 펑크 음악의 대표적인 소리입니다.",
            "줄이 프렛에 부딪히는 쇳소리까지 소리의 일부입니다. 음 사이의 '칙' 소리는 왼손으로 줄을 살짝 덮고 때린 고스트 노트입니다.",
            "마지막에는 가장 낮은 E와 두 옥타브 위의 E를 함께 울립니다.",
        ],
    },
    "modern": {
        "brand": "fodera",
        "name": "액티브 5현 베이스",
        "feel": "깊은 저음부터 맑은 고음까지 넓고 매끈한 소리",
        "setup": "넓적한 픽업 2개 · 액티브 회로 · 손가락 연주 · 맑은 베이스 앰프",
        "points": [
            "건전지로 움직이는 액티브 회로가 잡음 없이 저음과 고음을 함께 끌어올려, 피아노처럼 맑고 고른 소리가 납니다.",
            "처음 두 화음은 낮은 근음과 높은 3도를 함께 짚은 겹음입니다. 베이스 한 대로 화음의 바닥과 빛깔을 함께 냅니다.",
            "가운데는 높은 줄에서 해머링으로 올라가 미끄러진 뒤, 비브라토로 노래하듯 흔듭니다.",
            "마지막 음은 다섯 번째 줄인 낮은 B줄을 그냥 튕긴 소리로, 보통 베이스의 가장 낮은 음보다 다섯 반음 낮습니다(약 31Hz). "
            "작은 스피커에서는 잘 들리지 않으니 이어폰이나 큰 스피커로 들어 보세요.",
        ],
    },
})

# 안내 페이지에서 비교해 들려줄 순서 (P-90 레스폴은 레스폴 상세 화면에서만)
TONE_ORDER = ["strat", "tele", "lespaul", "semi", "prs"]
BASS_TONE_ORDER = ["pbass", "jbass", "modern"]


def tone_key(item):
    """전시물 이름과 사양으로 어떤 소리를 낼지 고른다."""
    name = item["name"]
    # 베이스: 프레시전 / 포데라와 소프바 픽업 5현(액티브) / 나머지 레이클랜드(재즈 베이스 모양)
    if "프레시전" in name:
        return "pbass"
    if item["brand"] == "Fodera" or (item["brand"] == "Lakland" and "소프바" in item["specs"]):
        return "modern"
    if item["brand"] == "Lakland":
        return "jbass"
    if "스트라토" in name:
        return "strat"
    if "텔레" in name:
        return "tele"
    if "ES-335" in name:
        return "semi"
    if "레스폴" in name:
        return "lespaul-p90" if "P-90" in item["specs"] else "lespaul"
    if item["brand"] == "PRS":
        return "prs"
    return None


def tone_of(item):
    key = tone_key(item)
    return dict(TONES[key], id=key) if key else None


@app.route("/guitar/<int:guitar_id>")
def guitar(guitar_id):
    db = get_db()
    item = db.execute("SELECT * FROM guitars WHERE id = ?", (guitar_id,)).fetchone()
    if item is None:
        flash("없는 전시물입니다.")
        return redirect(url_for("index"))

    prev_item = db.execute("SELECT id, name FROM guitars WHERE id < ? ORDER BY id DESC LIMIT 1",
                           (guitar_id,)).fetchone()
    next_item = db.execute("SELECT id, name FROM guitars WHERE id > ? ORDER BY id LIMIT 1",
                           (guitar_id,)).fetchone()

    features = [f for f in item["features"].split("\n") if f.strip()]
    specs = [line.split("|") for line in item["specs"].split("\n") if "|" in line]
    kind = "베이스" if item["category"] in BASS_ROOMS else "기타"
    return render_template("detail.html", item=item, features=features, specs=specs, kind=kind,
                           prev_item=prev_item, next_item=next_item, tone=tone_of(item))


@app.route("/map")
def store_map():
    return render_template("map.html")


# ------------------------------------------------------------------
# 라운지: 수업 과제로 만든 작은 앱 네 개를 휴대폰 액자에 담아 건다
# ------------------------------------------------------------------
# src 는 액자(iframe) 안에 띄울 앱 주소, image 는 카드에 쓰는 화면 사진(366x446)
LOUNGE = [
    {
        "slug": "weather",
        "name": "간단 날씨",
        "eng": "Weather",
        "tagline": "전시 보러 가는 날, 우산이 필요할까",
        "made": "11주차",
        "kind": "날씨",
        "source": "Open-Meteo",
        "src": "/apps/weather/index.html",
        "image": "/img/lounge/weather.jpg",
        "restyled": True,
        "summary": "지금 있는 곳의 날씨를 저절로 찾아 보여 주고, 도시 이름으로 다른 곳의 날씨도 찾아볼 수 있는 앱입니다. "
                   "기온과 날씨 그림, 체감온도·습도·바람·강수확률을 카드 한 장에 모았고, "
                   "비 올 확률이 50% 이상이면 우산을 챙기라고 알려 줍니다.",
        "features": [
            "처음 열면 위치 사용을 물어보고, 허락하면 지금 있는 곳의 날씨를 바로 보여 줌",
            "도시 이름(예: 서울, Tokyo)으로 검색해서 다른 곳의 날씨 보기",
            "비 올 확률이 50% 이상이면 우산 안내",
            "위치를 막았거나 인터넷이 끊겼을 때도 무엇을 하면 되는지 쉬운 말로 안내",
        ],
        "howto": "위치 사용을 허락하거나, 위쪽 검색창에 도시 이름을 넣어 보세요.",
        "specs": [
            ("만든 때", "11주차 과제"),
            ("날씨 자료", "Open-Meteo (인증키 없이 무료)"),
            ("장소 이름", "Open-Meteo 지오코딩, BigDataCloud"),
            ("만든 도구", "HTML · CSS · JavaScript"),
            ("라운지에서 바꾼 것", "색과 글꼴을 전시관에 맞춤, 다크 모드"),
        ],
    },
    {
        "slug": "bus",
        "name": "경기 버스 도착정보",
        "eng": "Bus Arrival",
        "tagline": "정류소에 들어올 버스를 실시간으로",
        "made": "12주차",
        "kind": "교통",
        "source": "공공데이터포털",
        "src": "/apps/bus/index.html",
        "image": "/img/lounge/bus.jpg",
        "restyled": True,
        "summary": "경기도 버스정보시스템의 공공데이터로, 정류소에 곧 들어올 버스와 남은 시간을 보여 주는 앱입니다. "
                   "버스 종류마다 색을 달리하고, 좌석버스는 빈자리 수를, 일반버스는 혼잡도를 함께 보여 줍니다. "
                   "남은 시간은 1초마다 줄어들고, 도착 정보는 30초마다 저절로 새로 고쳐집니다.",
        "features": [
            "정류소 ID 9자리로 도착 정보 보기 (이름 검색은 「경기도_정류소 조회」 활용신청 뒤에 됨)",
            "버스 종류별 색 표시와 빈자리 · 혼잡도 · 저상버스 표시",
            "도착순 · 번호순 정렬, 최근 본 정류소 기억",
            "남은 시간은 1초마다, 도착 정보는 30초마다 새로 고침",
        ],
        "howto": "앱 안의 '예시 정류소 ID 202000005 보기' 단추를 누르면 바로 도착 정보가 나옵니다.",
        "specs": [
            ("만든 때", "12주차 과제"),
            ("버스 자료", "공공데이터포털 「경기도_버스도착정보 조회」"),
            ("인증키", "필요 (깃허브에 올리지 않고 따로 보관)"),
            ("만든 도구", "HTML · CSS · JavaScript (역할별 파일 5개)"),
            ("라운지에서 바꾼 것", "색과 글꼴을 전시관에 맞춤, 다크 모드"),
        ],
    },
    {
        "slug": "cinema",
        "name": "영화 예매",
        "eng": "Cinema",
        "tagline": "극장 앱 두 개를 한 화면에",
        "made": "11주차",
        "kind": "예매",
        "source": "KOBIS",
        "src": "/apps/cinema/index.html",
        "image": "/img/lounge/cinema.jpg",
        "restyled": False,
        "summary": "CGV와 메가박스 앱 화면을 참고해 따라 만든 영화 예매 앱입니다. 위쪽 로고를 누르면 두 극장의 화면이 서로 바뀝니다. "
                   "영화와 극장, 날짜, 시간을 고르고 인원과 좌석을 정해 결제하면 모바일 티켓이 나옵니다. "
                   "상영작과 관객 수는 영화진흥위원회(KOBIS)의 2026년 11월 15일 박스오피스 자료를 썼습니다.",
        "features": [
            "위쪽 로고를 누르면 CGV ↔ 메가박스 화면 바꾸기",
            "영화 · 시간 → 인원 · 좌석 → 결제 → 예매 완료(모바일 티켓)로 이어지는 4단계 예매",
            "예매 내역은 이 브라우저에만 저장 (실제 결제는 일어나지 않음)",
            "파일 하나(index.html)에 화면 · 디자인 · 동작을 모두 담음",
        ],
        "howto": "아래 탭의 '예매'를 눌러 영화 한 편을 끝까지 예매해 보세요.",
        "specs": [
            ("만든 때", "11주차 과제"),
            ("상영작 자료", "KOBIS 일일 박스오피스 (2026.11.15)"),
            ("시간표 · 좌석 · 가격", "화면을 채우기 위한 예시값"),
            ("만든 도구", "HTML · CSS · JavaScript (파일 1개)"),
            ("라운지에서 바꾼 것", "없음 (극장 앱을 따라 만든 작품이라 원래 색 그대로)"),
        ],
    },
    {
        "slug": "rain",
        "name": "사전비",
        "eng": "Dictionary Rain",
        "tagline": "국어사전 단어가 비처럼 쏟아지는 타자 게임",
        "made": "9주차",
        "kind": "게임",
        "source": "국어사전 35만 단어",
        "src": "/apps/rain/index.html",
        "image": "/img/lounge/rain.jpg",
        "restyled": False,
        "summary": "국어사전에서 뽑은 단어가 화면 위에서 떨어지고, 바닥에 닿기 전에 그 단어를 쳐서 없애는 한글 타자 게임입니다. "
                   "연달아 맞힐수록 점수 배율이 오르고, 10단어마다 레벨이 올라 단어가 더 길고 빨라집니다. "
                   "게임이 끝나면 놓친 단어를 눌러 표준국어대사전에서 뜻을 찾아볼 수 있습니다.",
        "features": [
            "떨어지는 단어를 치고 Enter 나 Space 로 맞히기",
            "💣 화면 싹쓸이 · ❄️ 4초 얼리기 · 💖 체력 +1 아이템",
            "5콤보마다 점수 배율이 올라 최대 ×8, 10단어마다 레벨 업",
            "놓친 단어는 표준국어대사전 뜻풀이로 연결",
        ],
        "howto": "액자 안을 한 번 누른 뒤 START 를 누르세요. 키보드로 치는 게임이라 컴퓨터에서 하기 좋습니다.",
        "specs": [
            ("만든 때", "9주차 과제"),
            ("단어", "한국어 단어 목록 2~7글자 35만여 개 (korean_wordlist)"),
            ("뜻 찾기", "표준국어대사전"),
            ("만든 도구", "HTML · CSS · JavaScript, canvas"),
            ("라운지에서 바꾼 것", "없음 (게임 화면 그대로)"),
        ],
    },
]
LOUNGE_BY_SLUG = {a["slug"]: a for a in LOUNGE}


@app.route("/lounge")
def lounge():
    return render_template("lounge.html", apps=LOUNGE)


@app.route("/lounge/<slug>")
def lounge_app(slug):
    item = LOUNGE_BY_SLUG.get(slug)
    if item is None:
        abort(404)
    i = LOUNGE.index(item)
    prev_item = LOUNGE[i - 1] if i > 0 else None
    next_item = LOUNGE[i + 1] if i + 1 < len(LOUNGE) else None
    return render_template("lounge_app.html", item=item, no=i + 1,
                           prev_item=prev_item, next_item=next_item)


# ------------------------------------------------------------------
# 기타 안내 (처음 보는 사람을 위한 생김새 · 용어 · 역사)
# ------------------------------------------------------------------
# 안내 페이지 기타 그림의 번호와 같은 순서
GUIDE_PARTS = [
    ("헤드", "Headstock", "넥 끝의 넓적한 부분. 줄감개가 달리고, 회사마다 모양이 달라 기타의 얼굴 역할을 한다."),
    ("줄감개", "Tuning Pegs", "줄을 감거나 풀어서 음 높이를 맞추는 손잡이. 줄 하나에 하나씩, 모두 여섯 개다."),
    ("너트", "Nut", "헤드와 지판 사이의 작은 막대. 줄 간격을 잡아 주고, 줄이 떨리기 시작하는 지점이다."),
    ("지판 · 프렛", "Fretboard · Frets", "왼손으로 줄을 누르는 면과 그 위에 박힌 금속 막대. 프렛 한 칸을 옮길 때마다 음이 반음씩 바뀐다."),
    ("넥", "Neck", "몸통에서 길게 뻗은 손잡이. 두께와 모양에 따라 손에 잡히는 느낌이 달라진다."),
    ("줄", "Strings", "여섯 가닥의 쇠줄. 굵은 줄일수록 낮은 소리가 난다."),
    ("픽업 셀렉터", "Selector Switch", "여러 픽업 가운데 어느 것의 소리를 낼지 고르는 스위치."),
    ("픽업", "Pickups", "줄의 떨림을 전기 신호로 바꾸는 장치. 일렉 기타 소리의 성격을 가장 크게 좌우한다."),
    ("바디", "Body", "기타의 몸통. 나무 종류와 모양, 속이 찼는지 비었는지가 소리와 무게를 정한다."),
    ("브리지", "Bridge", "몸통에서 줄을 붙잡아 두는 부품. 줄 높이와 음정을 미세하게 맞출 수 있다."),
    ("노브", "Knobs", "소리 크기(볼륨)와 음색(톤)을 조절하는 돌림 손잡이."),
]

# 전시물 설명에 나오는 용어. 안내 페이지에는 묶음별로 보여 주고, 상세 페이지에서는 말풍선으로 띄운다.
GLOSSARY_GROUPS = [
    ("픽업 종류", [
        ("싱글코일", "코일이 하나인 픽업. 맑고 찰랑이는 소리가 나지만 잡음이 조금 섞이기 쉽다. 펜더 기타의 상징이다."),
        ("험버커", "코일 두 개를 붙여 '웅' 하는 잡음(험)을 없앤 픽업. 두껍고 힘 있는 소리를 낸다. 깁슨과 PRS가 주로 쓴다."),
        ("P-90", "깁슨의 초창기 싱글코일 픽업. 보통 싱글코일보다 굵고 거친 소리를 낸다. 크림색 비누처럼 생겼다."),
        ("HSS", "픽업 배치를 줄인 말. 브리지 쪽에 험버커(H) 하나, 나머지 두 자리에 싱글코일(S) 두 개를 단 구성이다."),
    ]),
    ("나무", [
        ("마호가니", "붉은 갈색의 묵직한 나무. 중저음이 두툼하고 따뜻한 소리를 낸다. 깁슨과 PRS의 몸통·넥에 많이 쓴다."),
        ("메이플", "밝은 색의 단단한 나무. 소리가 또렷하고 밝다. 상판, 넥, 지판에 두루 쓴다."),
        ("앨더", "가볍고 소리가 고르게 퍼지는 나무. 펜더 몸통의 대표 재료다."),
        ("로즈우드", "짙은 갈색의 기름기 있는 나무. 지판에 많이 쓰며 손끝에 닿는 느낌이 부드럽다."),
        ("흑단", "검고 아주 단단한 나무(에보니). 고급 기타의 지판에 쓰며 소리가 또렷하다."),
        ("상판", "몸통 윗면에 덧붙인 나무판('탑'). 무늬가 고운 메이플을 얹어 보기 좋게 하고 소리를 밝게 한다."),
        ("플레임", "메이플에 나타나는 호랑이 줄무늬 같은 결. 보는 각도에 따라 일렁이듯 반짝인다."),
        ("퀼트", "메이플에 나타나는, 솜이불을 누빈 듯 둥글게 부푼 무늬. 플레임보다 드물다."),
    ]),
    ("몸통 모양", [
        ("싱글컷", "넥 옆을 한쪽만 파낸 몸통 모양. 레스폴과 텔레캐스터가 대표적이다."),
        ("더블 컷어웨이", "넥 양옆을 모두 파낸 몸통 모양. 높은 프렛까지 손이 잘 닿는다."),
        ("콘투어 바디", "몸에 닿는 부분을 둥글게 깎아 낸 몸통. 오래 메고 연주해도 편하다."),
        ("세미할로우", "몸통 양옆은 비우고 가운데에만 나무 기둥을 넣은 구조. 속 빈 기타의 울림과 꽉 찬 기타의 또렷함을 함께 갖는다."),
        ("f자 울림구멍", "바이올린처럼 몸통에 뚫은 f 모양 구멍. 속이 빈 기타의 울림을 밖으로 내보낸다."),
        ("스케일", "너트에서 브리지까지 줄이 떨리는 길이. 길면(펜더 25.5인치) 팽팽하고 쨍한 소리, 짧으면(깁슨 24.75인치) 부드러운 소리가 난다."),
    ]),
    ("부품 · 장식", [
        ("트레몰로", "손잡이(암)로 브리지를 움직여 음을 출렁이게 하는 장치."),
        ("랩어라운드", "줄을 브리지 뒤쪽에서 감아 걸어 앞으로 넘기는 단순한 브리지."),
        ("픽가드", "피크에 몸통이 긁히지 않도록 붙인 얇은 판. 색과 무늬에 따라 기타의 인상이 크게 달라진다."),
        ("바인딩", "몸통이나 지판 가장자리에 두른 띠. 나무를 보호하고 윤곽을 또렷하게 보여 준다."),
        ("자개", "조개껍데기 안쪽의 반짝이는 부분. 지판에 박아 위치 표시와 장식으로 쓴다."),
        ("금도금", "금속 부품에 금을 얇게 입힌 것. 고급 모델에 화려함을 더한다."),
        ("하드웨어", "브리지, 줄감개, 노브처럼 기타에 달린 금속 부품을 통틀어 이르는 말."),
    ]),
    ("색과 소리", [
        ("선버스트", "가운데는 밝고 가장자리로 갈수록 어두워지는 칠. 해가 퍼지는 모양에서 온 이름이다."),
        ("마감", "기타 겉면의 칠. 색뿐 아니라 광택과 나무결이 비치는 정도까지 정한다."),
        ("토터스 쉘", "거북 등껍질 무늬. 픽가드에 많이 쓰는 오래된 멋의 무늬다."),
        ("내추럴", "색을 칠하지 않고 투명하게 마감해 나무색과 결을 그대로 보이는 것."),
        ("서스테인", "줄을 한 번 튕긴 뒤 소리가 이어지는 길이. 길수록 음이 오래 울린다."),
    ]),
    ("앰프 · 이펙터", [
        ("앰프", "기타의 작은 전기 신호를 키워 스피커로 내보내는 장치. 일부러 세게 키워 소리를 찌그러뜨리기도 한다."),
        ("크런치", "앰프를 세게 키워 소리가 살짝 거칠게 찌그러진 상태. 록 음악의 기본 소리다."),
        ("하이게인", "앰프를 아주 세게 키워 소리를 많이 찌그러뜨린 상태. 헤비한 록과 메탈에서 쓴다."),
        ("컴프레서", "큰 소리는 누르고 작은 소리는 끌어올려 소리 크기를 고르게 만드는 장치."),
        ("리버브", "방이나 홀에서 소리가 벽에 부딪혀 남는 울림을 흉내 내는 효과."),
        ("스프링 리버브", "앰프 안에 넣은 용수철로 울림을 만드는 장치. '찰방' 하는 독특한 울림이 펜더 앰프의 상징이다."),
        ("딜레이", "소리를 조금 늦게 한 번 더 들려주는 메아리 효과."),
        ("슬랩백", "0.1초쯤 뒤에 딱 한 번 돌아오는 짧은 메아리. 컨트리와 로커빌리에서 즐겨 쓴다."),
    ]),
    ("연주법", [
        ("파워 코드", "바탕음과 5도 음만 치는 단단한 화음. 많이 찌그러뜨려도 뭉개지지 않아 록에서 많이 쓴다."),
        ("팜 뮤트", "오른손 날로 브리지 쪽 줄을 살짝 눌러 '둥둥' 짧게 끊어지는 소리를 내는 연주법."),
        ("벤딩", "누른 줄을 옆으로 밀어 올려 음을 높이는 연주법. 노래하듯 음이 미끄러진다."),
        ("비브라토", "누른 줄을 잘게 흔들어 음을 떨리게 하는 연주법."),
        ("해머링", "줄을 다시 치지 않고 왼손가락으로 지판을 두드려 다음 음을 내는 연주법."),
        ("치킨 피킹", "줄을 손가락으로 튕기고 곧바로 막아, 닭이 쪼는 듯 '칙칙' 끊기는 소리를 내는 컨트리 연주법."),
        ("트왱", "줄을 튕기는 순간 '깡' 하고 튀어나오는 탄력 있는 소리. 텔레캐스터의 상징이다."),
    ]),
    ("베이스", [
        ("프레시전 베이스", "1951년 펜더가 내놓은 첫 일렉트릭 베이스. 프렛이 있어 콘트라베이스보다 음을 '정확하게(precision)' 짚을 수 있다는 뜻의 이름이다."),
        ("재즈 베이스", "1960년 펜더가 내놓은 두 번째 베이스. 싱글코일 두 개와 가는 넥, 허리가 비스듬한 몸통으로 프레시전보다 밝고 또렷한 소리를 낸다."),
        ("스플릿 코일", "코일을 둘로 나누어 줄 두 개씩 맡게 한 베이스 픽업. 잡음이 적고 소리가 두툼하다. 1957년부터 프레시전 베이스에 달렸다."),
        ("소프바", "비누처럼 넓적한 직사각형 덮개를 씌운 픽업. 덮개 속 코일의 수와 배치는 픽업마다 다르다."),
        ("5현", "보통 네 줄인 베이스에 낮은 B줄을 하나 더한 것. 가장 낮은 음이 다섯 반음 더 내려간다."),
        ("넥 스루", "넥 나무가 몸통 끝까지 한 줄기로 이어지고 양옆에 몸통 나무를 붙인 구조. 이음매가 없어 줄의 떨림이 오래 이어진다."),
        ("버얼", "나무 줄기에 생긴 혹을 켜서 얻은 판. 소용돌이와 점박이 무늬가 하나도 같지 않아 고급 악기의 상판으로 쓴다."),
        ("핑거 레스트", "초기 베이스의 줄 옆에 단 작은 받침. 엄지로 줄을 튕길 때 나머지 손가락을 걸쳐 두었다."),
        ("액티브", "건전지로 움직이는 회로(프리앰프)를 몸통 안에 넣은 방식. 잡음이 적고 노브로 저음·고음을 넓게 조절할 수 있다."),
        ("슬랩", "엄지로 줄을 때리고 검지로 줄을 잡아채 튕기는 베이스 연주법. '퉁 탁' 하는 타악기 같은 소리가 펑크 음악의 상징이다."),
        ("고스트 노트", "줄을 짚은 손의 힘을 빼고 튕겨 음 없이 '툭' 하는 소리만 내는 것. 리듬에 잔걸음을 더한다."),
    ]),
]

# 기본 부위는 안내 페이지 그림에서 설명하므로 용어 묶음에는 넣지 않고 말풍선에만 쓴다
PART_TERMS = {
    "바디": "기타의 몸통. 나무 종류와 모양이 소리와 무게를 정한다.",
    "넥": "몸통에서 길게 뻗은 손잡이 부분. 왼손으로 잡고 줄을 누른다.",
    "지판": "넥 앞면에 붙인 판. 손가락으로 줄을 누르는 면이다.",
    "프렛": "지판에 박힌 금속 막대. 한 칸 옮길 때마다 음이 반음씩 바뀐다.",
    "픽업": "줄의 떨림을 전기 신호로 바꾸는 장치. 소리의 성격을 가장 크게 좌우한다.",
    "브리지": "몸통에서 줄을 붙잡아 두는 부품.",
    "노브": "소리 크기(볼륨)와 음색(톤)을 조절하는 돌림 손잡이.",
}

GLOSSARY = dict(PART_TERMS)
for _group, _terms in GLOSSARY_GROUPS:
    GLOSSARY.update(_terms)

# 글에서 다른 모양으로 나오는 말 → 사전의 용어
TERM_ALIASES = {"탑": "상판", "버스트": "선버스트", "f자": "f자 울림구멍"}

# 긴 말부터 찾아야 "콘투어 바디"가 "바디"보다 먼저 잡힌다. 앞에 다른 글자가 붙은 말(예: 커넥)은 건너뛴다.
_TERM_RE = re.compile(r"(?<![가-힣A-Za-z])(" + "|".join(
    re.escape(t) for t in sorted(list(GLOSSARY) + list(TERM_ALIASES), key=len, reverse=True)) + ")")


@app.template_filter("tips")
def tips(text):
    """글 속 기타 용어에 누르면 설명이 뜨는 말풍선을 붙인다. 한 화면에서 같은 용어는 처음 한 번만."""
    seen = g.setdefault("tip_seen", set())

    def wrap(m):
        word = m.group(1)
        term = TERM_ALIASES.get(word, word)
        if term in seen:
            return word
        seen.add(term)
        desc = escape(GLOSSARY[term])
        return '<span class="term" tabindex="0" data-tip="%s" aria-label="%s: %s">%s</span>' % (
            desc, escape(word), desc, word)

    return Markup(_TERM_RE.sub(wrap, str(escape(text))))


BRAND_HISTORY = [
    ("1902", "Gibson", "깁슨 회사 설립",
     "미국 미시간주 칼라마주에서, 만돌린과 기타를 만들던 오빌 깁슨의 이름을 딴 회사가 세워졌다."),
    ("1946", "Fender", "펜더 회사 설립",
     "라디오 수리점을 하던 레오 펜더가 캘리포니아 풀러턴에서 회사를 세웠다."),
    ("1951", "Fender", "텔레캐스터",
     "1950년 '브로드캐스터'라는 이름으로 나왔다가 지금 이름이 되었다. 대량 생산된 첫 솔리드 바디 일렉트릭 기타로 꼽힌다."),
    ("1951", "Fender", "프레시전 베이스",
     "레오 펜더가 내놓은 첫 일렉트릭 베이스. 커다란 콘트라베이스 대신 기타처럼 메고 칠 수 있고, 프렛이 있어 음을 정확히 짚을 수 있었다."),
    ("1952", "Gibson", "레스폴",
     "기타리스트 레스 폴과 함께 만든 깁슨의 첫 솔리드 바디 기타. 처음에는 P-90 픽업을 달았다."),
    ("1954", "Fender", "스트라토캐스터",
     "몸에 맞춰 깎은 몸통, 싱글코일 세 개, 트레몰로 브리지로 지금까지 가장 널리 쓰이는 모양이 되었다."),
    ("1954", "Gibson", "레스폴 커스텀",
     "검은 몸통에 금빛 부품을 단 고급형. '블랙 뷰티'라는 별명이 붙었다."),
    ("1957", "Gibson", "험버커 픽업",
     "잡음을 없앤 험버커 픽업이 깁슨 기타에 달리기 시작해, 레스폴 소리의 기준이 되었다."),
    ("1957", "Fender", "프레시전 베이스의 새 모습",
     "둘로 나뉜 스플릿 코일 픽업과 몸에 맞춰 깎은 몸통으로 바뀌어, 지금까지 이어지는 프레시전 베이스의 모습이 되었다."),
    ("1958", "Gibson", "ES-335",
     "속을 반쯤 비운 세미할로우 구조로 재즈부터 록까지 두루 쓰이게 되었다."),
    ("1960", "Fender", "재즈 베이스",
     "싱글코일 픽업 두 개와 가는 넥, 허리가 비스듬한 몸통을 단 펜더의 두 번째 베이스. 프레시전보다 밝고 또렷한 소리를 낸다."),
    ("1983", "Fodera", "포데라 설립",
     "비니 포데라와 조이 라우리셀라가 뉴욕 브루클린에 공방을 열었다. 빅터 우튼, 앤서니 잭슨 같은 연주자들이 쓰는 베이스를 손으로 만든다."),
    ("1985", "PRS", "PRS 설립",
     "폴 리드 스미스가 메릴랜드주 아나폴리스에서 회사를 세우고, 첫 모델인 커스텀(지금의 커스텀 24)을 내놓았다."),
    ("1994", "Lakland", "레이클랜드 설립",
     "댄 레이킨과 악기 제작자 휴 맥팔랜드가 시카고에서 세웠다. 펜더의 옛 베이스 모양에 새로운 브리지와 회로를 더한 베이스로 이름을 알렸다."),
]


@app.route("/guide")
def guide():
    # 소리마다 그 소리를 내는 전시물을 묶어 '전시 보기' 링크로 보여 준다
    examples = {key: [] for key in TONES}
    for row in get_db().execute("SELECT id, name, brand, specs FROM guitars ORDER BY id").fetchall():
        key = tone_key(row)
        if key == "lespaul-p90":
            key = "lespaul"
        if key:
            examples[key].append(row)
    tone_groups = [
        ("기타", [dict(TONES[key], id=key, examples=examples[key]) for key in TONE_ORDER]),
        ("베이스", [dict(TONES[key], id=key, examples=examples[key]) for key in BASS_TONE_ORDER]),
    ]
    return render_template("guide.html", parts=GUIDE_PARTS, groups=GLOSSARY_GROUPS,
                           history=BRAND_HISTORY, tone_groups=tone_groups)


# ------------------------------------------------------------------
# 회원가입 / 로그인
# ------------------------------------------------------------------
@app.route("/signup", methods=["GET", "POST"])
def signup():
    if request.method == "POST":
        userid = request.form.get("userid", "").strip()
        nickname = request.form.get("nickname", "").strip()
        password = request.form.get("password", "")
        password2 = request.form.get("password2", "")

        error = None
        if len(userid) < 4:
            error = "아이디는 4자 이상 입력하세요."
        elif not nickname:
            error = "별명을 입력하세요."
        elif len(password) < 4:
            error = "비밀번호는 4자 이상 입력하세요."
        elif password != password2:
            error = "비밀번호가 서로 다릅니다."
        else:
            db = get_db()
            exists = db.execute("SELECT 1 FROM users WHERE userid = ?", (userid,)).fetchone()
            if exists:
                error = "이미 쓰고 있는 아이디입니다."

        if error:
            flash(error)
            return render_template("signup.html", userid=userid, nickname=nickname)

        db = get_db()
        # 비밀번호는 그대로 저장하지 않고 암호화해서 넣는다
        db.execute("INSERT INTO users (userid, nickname, password) VALUES (?, ?, ?)",
                   (userid, nickname, generate_password_hash(password)))
        db.commit()
        flash("회원가입이 끝났습니다. 로그인해 주세요.")
        return redirect(url_for("login"))

    return render_template("signup.html", userid="", nickname="")


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        userid = request.form.get("userid", "").strip()
        password = request.form.get("password", "")

        db = get_db()
        user = db.execute("SELECT * FROM users WHERE userid = ?", (userid,)).fetchone()
        if user is None or not check_password_hash(user["password"], password):
            flash("아이디나 비밀번호가 맞지 않습니다.")
            return render_template("login.html", userid=userid)

        session.clear()
        session["user_id"] = user["id"]
        session["userid"] = user["userid"]       # check_login_user() 가 회원 번호와 함께 확인한다
        session["nickname"] = user["nickname"]
        flash(user["nickname"] + "님 반갑습니다.")

        target = request.args.get("next")
        return redirect(target if target else url_for("index"))

    return render_template("login.html", userid="")


@app.route("/logout")
def logout():
    session.clear()
    flash("로그아웃했습니다.")
    return redirect(url_for("index"))


# ------------------------------------------------------------------
# 게시판
# ------------------------------------------------------------------
PAGE_SIZE = 10


@app.route("/board")
def board():
    db = get_db()
    keyword = request.args.get("q", "").strip()
    page = max(1, request.args.get("page", 1, type=int))

    where, params = "", []
    if keyword:
        where = "WHERE p.title LIKE ? OR p.content LIKE ?"
        params = ["%" + keyword + "%", "%" + keyword + "%"]

    total = db.execute("SELECT COUNT(*) FROM posts p " + where, params).fetchone()[0]
    posts = db.execute("""
        SELECT p.*, u.nickname,
               (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count
        FROM posts p JOIN users u ON p.user_id = u.id
        """ + where + " ORDER BY p.id DESC LIMIT ? OFFSET ?",
        params + [PAGE_SIZE, (page - 1) * PAGE_SIZE]).fetchall()

    last_page = max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
    return render_template("board.html", posts=posts, page=page,
                           last_page=last_page, keyword=keyword, total=total)


@app.route("/board/write", methods=["GET", "POST"])
@login_required
def write():
    if request.method == "POST":
        title = request.form.get("title", "").strip()
        content = request.form.get("content", "").strip()
        if not title or not content:
            flash("제목과 내용을 모두 입력하세요.")
            return render_template("post_form.html", post=None, title=title, content=content)

        db = get_db()
        cur = db.execute("INSERT INTO posts (user_id, title, content) VALUES (?, ?, ?)",
                         (session["user_id"], title, content))
        db.commit()
        return redirect(url_for("post_view", post_id=cur.lastrowid))

    return render_template("post_form.html", post=None, title="", content="")


@app.route("/board/<int:post_id>")
def post_view(post_id):
    db = get_db()
    db.execute("UPDATE posts SET views = views + 1 WHERE id = ?", (post_id,))
    db.commit()

    post = db.execute("""
        SELECT p.*, u.nickname FROM posts p JOIN users u ON p.user_id = u.id
        WHERE p.id = ?""", (post_id,)).fetchone()
    if post is None:
        flash("없는 글입니다.")
        return redirect(url_for("board"))

    comments = db.execute("""
        SELECT c.*, u.nickname FROM comments c JOIN users u ON c.user_id = u.id
        WHERE c.post_id = ? ORDER BY c.id""", (post_id,)).fetchall()
    return render_template("post_view.html", post=post, comments=comments)


@app.route("/board/<int:post_id>/edit", methods=["GET", "POST"])
@login_required
def post_edit(post_id):
    db = get_db()
    post = db.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
    if post is None:
        flash("없는 글입니다.")
        return redirect(url_for("board"))
    if post["user_id"] != session["user_id"]:       # 쓴 사람만 고칠 수 있다
        flash("내가 쓴 글만 고칠 수 있습니다.")
        return redirect(url_for("post_view", post_id=post_id))

    if request.method == "POST":
        title = request.form.get("title", "").strip()
        content = request.form.get("content", "").strip()
        if not title or not content:
            flash("제목과 내용을 모두 입력하세요.")
            return render_template("post_form.html", post=post, title=title, content=content)

        db.execute("UPDATE posts SET title = ?, content = ? WHERE id = ?",
                   (title, content, post_id))
        db.commit()
        return redirect(url_for("post_view", post_id=post_id))

    return render_template("post_form.html", post=post,
                           title=post["title"], content=post["content"])


@app.route("/board/<int:post_id>/delete", methods=["POST"])
@login_required
def post_delete(post_id):
    db = get_db()
    post = db.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
    if post is None:
        flash("없는 글입니다.")
    elif post["user_id"] != session["user_id"]:
        flash("내가 쓴 글만 지울 수 있습니다.")
        return redirect(url_for("post_view", post_id=post_id))
    else:
        db.execute("DELETE FROM comments WHERE post_id = ?", (post_id,))
        db.execute("DELETE FROM posts WHERE id = ?", (post_id,))
        db.commit()
        flash("글을 지웠습니다.")
    return redirect(url_for("board"))


@app.route("/board/<int:post_id>/comment", methods=["POST"])
@login_required
def comment_write(post_id):
    content = request.form.get("content", "").strip()
    if content:
        db = get_db()
        db.execute("INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)",
                   (post_id, session["user_id"], content))
        db.commit()
    else:
        flash("댓글 내용을 입력하세요.")
    return redirect(url_for("post_view", post_id=post_id))


@app.route("/comment/<int:comment_id>/delete", methods=["POST"])
@login_required
def comment_delete(comment_id):
    db = get_db()
    comment = db.execute("SELECT * FROM comments WHERE id = ?", (comment_id,)).fetchone()
    if comment is None:
        return redirect(url_for("board"))
    if comment["user_id"] != session["user_id"]:
        flash("내가 쓴 댓글만 지울 수 있습니다.")
    else:
        db.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
        db.commit()
    return redirect(url_for("post_view", post_id=comment["post_id"]))


# 서버가 켜질 때 표를 준비한다 (Vercel 은 python app.py 로 켜지 않으므로 여기서 부른다)
init_db()

if __name__ == "__main__":
    app.run(debug=True)
