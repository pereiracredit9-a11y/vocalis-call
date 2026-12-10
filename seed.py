"""Popula o banco com uma conta de demonstracao e dados realistas.

Uso:
    py seed.py            # recria os dados da conta demo
    py seed.py --reset    # apaga o banco e recria do zero

Conta: demo@vocalis.app / demo123
"""
from __future__ import annotations

import json
import os
import random
import sys
import datetime as dt

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from app import core  # noqa: E402

random.seed(7)

DEMO_EMAIL = "demo@vocalis.app"
DEMO_PASS = "demo123"

# conta do dono: sobrevive em qualquer instancia (o seed roda no cold start)
OWNER_EMAIL = "ticleidson@gmail.com"
OWNER_PASS = "fortvia123"
OWNER_NAME = "Ticleidson"


def ensure_owner() -> int:
    """Cria a conta do dono se ela ainda nao existir nesta instancia."""
    email = OWNER_EMAIL.strip().lower()
    row = core.q1("SELECT id FROM users WHERE email=?", (email,))
    if row:
        return int(row["id"])

    now = core.now_iso()
    uid = core.ex(
        "INSERT INTO users(email,name,pass,plan,plan_status,created_at,trial_ends) VALUES(?,?,?,?,?,?,?)",
        (email, OWNER_NAME, core.hash_password(OWNER_PASS), "escala", "active", now, None),
    )
    core.ex(
        "INSERT INTO settings(user_id,tts_provider,tts_key,tts_voice,webhook,updated_at) VALUES(?,?,?,?,?,?)",
        (uid, "offline", "", "nova", "", now),
    )
    core.log_event(uid, "auth", "Conta criada")
    return int(uid)


def reset_all() -> None:
    if os.path.exists(core.DB_PATH):
        for suffix in ("", "-wal", "-shm"):
            try:
                os.remove(core.DB_PATH + suffix)
            except OSError:
                pass
    core.init_db()


def iso_ago(days: float = 0, minutes: float = 0) -> str:
    t = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days, minutes=minutes)
    return t.replace(microsecond=0).isoformat()


def main() -> None:
    if "--reset" in sys.argv:
        reset_all()
    core.init_db()

    # limpa a conta demo anterior
    old = core.q1("SELECT id FROM users WHERE email=?", (DEMO_EMAIL,))
    if old:
        uid = old["id"]
        for table in ("calls", "outbox", "events", "jobs", "campaigns", "audios", "contacts", "lists", "numbers", "settings", "sessions"):
            core.ex("DELETE FROM %s WHERE user_id=?" % table, (uid,))
        core.ex("DELETE FROM users WHERE id=?", (uid,))

    uid = core.ex(
        "INSERT INTO users(email,name,pass,plan,plan_status,created_at,trial_ends) VALUES(?,?,?,?,?,?,?)",
        (DEMO_EMAIL, "Equipe Vocalis Call", core.hash_password(DEMO_PASS), "escala", "active", iso_ago(38), None),
    )
    core.ex(
        "INSERT INTO settings(user_id,tts_provider,tts_key,tts_voice,webhook,updated_at) VALUES(?,?,?,?,?,?)",
        (uid, "offline", "", "nova", "", core.now_iso()),
    )

    # ---------------------------------------------------------------- numeros
    nums = [
        ("Comercial", "5511987654321", "open", 0),
        ("Reengajamento", "5521991234567", "offline", 3),
    ]
    number_ids = []
    for label, phone, status, _ in nums:
        nid = core.ex(
            "INSERT INTO numbers(user_id,label,phone,status,connected_at,last_seen,created_at) VALUES(?,?,?,?,?,?,?)",
            (uid, label, phone, status, iso_ago(15), core.now_iso() if status == "open" else iso_ago(0, 240), iso_ago(15)),
        )
        number_ids.append(nid)

    # ---------------------------------------------------------------- audios
    audios = [
        ("Lembrete-vencimento", "tts", "Oi {nome}, passando para lembrar do seu vencimento amanha. Qualquer duvida, me chama aqui.", 12),
        ("Oferta-dezembro", "tts", "Ola {nome}! Sua condicao especial de dezembro esta liberada. Posso te explicar em um minuto?", 9),
        ("Reativacao-ouro", "upload", "", 14),
    ]
    audio_ids = []
    for i, (name, kind, text, secs) in enumerate(audios):
        path = f"audios/seed_{i}.wav"
        full = os.path.join(core.UPLOAD_DIR, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        if not os.path.exists(full):
            with open(full, "wb") as fh:
                fh.write(core.generate_tone_wav(text or name, seconds=secs, freq=392 + i * 40))
        aid = core.ex(
            "INSERT INTO audios(user_id,name,kind,path,duration_ms,voice,text,size_bytes,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (uid, name, kind, path, core.audio_duration_ms(path), "nova" if kind == "tts" else "",
             text, os.path.getsize(full), iso_ago(6 + i)),
        )
        audio_ids.append(aid)

    # ---------------------------------------------------------------- listas + contatos
    first = ["Mariana", "Carlos", "Ana", "Rodrigo", "Juliana", "Felipe", "Patricia", "Bruno",
             "Camila", "Thiago", "Larissa", "Gustavo", "Beatriz", "Rafael", "Fernanda", "Diego",
             "Aline", "Marcos", "Vanessa", "Leonardo", "Renata", "Vitor", "Priscila", "Andre"]
    last = ["Souza", "Almeida", "Lima", "Ferreira", "Costa", "Oliveira", "Santos", "Pereira",
            "Rodrigues", "Martins", "Barbosa", "Ribeiro", "Carvalho", "Gomes", "Araujo", "Melo"]
    tags_pool = ["cliente", "lead", "vip", "inativo", "renovacao"]

    def make_contacts(list_id: int, qty: int, start: int, tag: str) -> list[int]:
        ids = []
        for i in range(qty):
            name = f"{first[(start + i) % len(first)]} {last[(start * 3 + i) % len(last)]}"
            phone = f"5511{random.randint(90000000, 99999999)}"
            vars_ = {"plano": random.choice(["ouro", "prata", "bronze"]),
                     "vencimento": f"2026-{random.randint(1, 12):02d}-{random.randint(1, 28):02d}",
                     "cidade": random.choice(["Sao Paulo", "Rio de Janeiro", "Curitiba", "Recife", "Goiania"])}
            ids.append(core.ex(
                "INSERT INTO contacts(user_id,list_id,name,phone,vars,tags,created_at) VALUES(?,?,?,?,?,?,?)",
                (uid, list_id, name, phone, json.dumps(vars_), tag, iso_ago(20 - (i % 10))),
            ))
        return ids

    lists = [
        ("Clientes 2025", 24, 0, "cliente"),
        ("Reativacao", 18, 5, "inativo"),
        ("Leads do site", 12, 11, "lead"),
    ]
    list_contacts = {}
    for name, qty, start, tag in lists:
        lid = core.ex("INSERT INTO lists(user_id,name,created_at) VALUES(?,?,?)", (uid, name, iso_ago(21)))
        list_contacts[name] = (lid, make_contacts(lid, qty, start, tag))

    # ---------------------------------------------------------------- campanhas
    def create_campaign(name, kind, list_name, audio_id, status, created_days, ring=25000,
                        post_rules=None, started=None, finished=None):
        lid = list_contacts[list_name][0]
        return core.ex(
            """INSERT INTO campaigns(user_id,name,kind,list_id,audio_id,number_id,ring_ms,interval_min,interval_max,
               window_start,window_end,days,daily_cap,retry_no_answer,status,post_rules,created_at,started_at,finished_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (uid, name, kind, lid, audio_id, number_ids[0], ring, 20, 60, "09:00", "18:00",
             "[1,2,3,4,5]", 0, 1, status,
             json.dumps(post_rules or {}, ensure_ascii=False), iso_ago(created_days), started, finished),
        )

    rules = {
        "listened": "Oi {nome}, obrigado por ouvir! Se quiser falar comigo agora, e so responder esta mensagem.",
        "partial": "Oi {nome}, nao consegui te explicar tudo. Posso te ligar mais tarde?",
        "no_answer": "Oi {nome}, tentei te ligar agora ha pouco. Quando puder, me chama aqui.",
        "busy": "Oi {nome}, vi que voce estava ocupado. Me diz o melhor horario que eu ligo.",
    }

    # campanha concluida (historico de 14 dias)
    done_campaign = create_campaign("Lembrete de vencimento", "audio", "Reativacao", audio_ids[0],
                                    "done", 21, post_rules=rules, started=iso_ago(14), finished=iso_ago(12))
    # campanha em andamento
    running = create_campaign("Reativacao - clientes 2025", "audio", "Clientes 2025", audio_ids[2],
                              "running", 2, post_rules=rules, started=iso_ago(0, 90))
    # rascunho
    create_campaign("Leads do site - dezembro", "live", "Leads do site", None, "draft", 1, ring=30000)

    def add_jobs(campaign_id, contact_ids, statuses, results, day_spread=0):
        for pos, (cid, st) in enumerate(zip(contact_ids, statuses)):
            ended = None
            result = None
            ring_ms = 0
            listened = 0
            audio_ms = 0
            if st == "done":
                result = results[pos % len(results)]
                ring_ms = random.randint(8000, 26000)
                listened = random.randint(0, 9000)
                audio_ms = 9000
                ended = iso_ago(random.random() * day_spread if day_spread else 0,
                                random.randint(3, 180))
            jid = core.ex(
                """INSERT INTO jobs(campaign_id,user_id,contact_id,number_id,position,status,attempts,
                   claimed_by,started_at,ended_at,result,ring_ms,listened_ms,audio_ms,created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (campaign_id, uid, cid, number_ids[0], pos, st, 1 if st != "queued" else 0,
                 "sim" if st != "queued" else None, ended, ended, result, ring_ms, listened, audio_ms,
                 iso_ago(2)),
            )
            if st == "done":
                contact = core.q1("SELECT name,phone FROM contacts WHERE id=?", (cid,))
                core.ex("UPDATE contacts SET last_result=?,last_called=? WHERE id=?", (result, ended, cid))
                core.ex(
                    """INSERT INTO calls(job_id,campaign_id,user_id,contact_id,number_id,result,ring_ms,
                       listened_ms,audio_ms,started_at,ended_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                    (jid, campaign_id, uid, cid, number_ids[0], result, ring_ms, listened, audio_ms, ended, ended),
                )
                text = rules.get(result, "").replace("{nome}", (contact or {}).get("name", "").split(" ")[0])
                if text:
                    core.ex(
                        "INSERT INTO outbox(user_id,job_id,phone,text,status,created_at) VALUES(?,?,?,?,?,?)",
                        (uid, jid, (contact or {}).get("phone", ""), text, "sent", ended),
                    )

    done_contacts = list_contacts["Reativacao"][1]
    add_jobs(done_campaign, done_contacts,
             ["done"] * len(done_contacts),
             ["listened", "listened", "partial", "no_answer", "answered", "listened", "busy", "not_on_whatsapp"],
             day_spread=12)

    run_contacts = list_contacts["Clientes 2025"][1]
    statuses = ["done"] * 9 + ["queued"] * (len(run_contacts) - 9)
    add_jobs(running, run_contacts, statuses,
             ["listened", "partial", "answered", "no_answer", "talked", "listened"])

    core.ex("INSERT INTO events(user_id,type,message,payload,created_at) VALUES(?,?,?,?,?)",
            (uid, "seed", "Dados de demonstracao criados", "{}", core.now_iso()))

    print("Conta demo pronta")
    print(f"  login: {DEMO_EMAIL} / {DEMO_PASS}")
    print("  numeros:", len(number_ids), "listas: 3", "audios:", len(audio_ids))
    print("  campanhas: 3 (1 concluida, 1 em andamento, 1 rascunho)")

    ensure_owner()
    print(f"  conta do dono: {OWNER_EMAIL}")
    try:
        from app import owner_setup

        owner_setup.ensure()
    except Exception:
        pass


if __name__ == "__main__":
    main()
