"""Добавить последние N сессий Codex в историю текущего проекта Claude Code без перезаписи."""
import argparse
import base64
import json
import os
from datetime import datetime
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile
import uuid


def image(value):
    if value.startswith('data:image/'):
        head, data = value.split(';base64,', 1)
        mime = head[5:]
        base64.b64decode(data, validate=True)
    else:
        p = Path(value)
        if not p.is_absolute() or not p.is_file():
            return {'type': 'text', 'text': '[Изображение недоступно: '+value+']'}
        raw = p.read_bytes()
        if raw.startswith(b'\x89PNG\r\n\x1a\n'): mime = 'image/png'
        elif raw.startswith(b'\xff\xd8\xff'): mime = 'image/jpeg'
        elif raw.startswith((b'GIF87a', b'GIF89a')): mime = 'image/gif'
        elif raw[:4] == b'RIFF' and raw[8:12] == b'WEBP': mime = 'image/webp'
        else: raise ValueError('Неизвестный формат вложения')
        data = base64.b64encode(raw).decode('ascii')
    return {'type': 'image', 'source': {'type': 'base64', 'media_type': mime, 'data': data}}


def events(path, tid):
    modern, legacy = [], []; owner = None
    with path.open() as src:
        for n, line in enumerate(src):
            r = json.loads(line); a = r['payload']
            if r['type']=='session_meta': owner = a.get('id') or a.get('session_id')
            if r['type']!='event_msg' or a.get('thread_id', tid)!=tid: continue
            ts = r['timestamp']; k = a.get('type')
            if k=='item_completed':
                i=a['item']; role={'UserMessage':'user','AgentMessage':'assistant'}.get(i.get('type'))
                if role: modern.append((ts,i['id'],role,i['content'],i.get('questions')))
            elif k in ('user_message','agent_message'):
                parts=[{'type':'text','text':a['message']}]
                parts += [{'type':'image','url':u} for u in a.get('images') or []]
                parts += [{'type':'local_image','path':u} for u in a.get('local_images') or []]
                legacy.append((ts,f'{path.name}:{n}','user' if k=='user_message' else 'assistant',parts,None))
    if owner!=tid: raise ValueError('Не совпал владелец части журнала')
    return modern or legacy


def convert(thread, files, cwd, version):
    tid=thread['id']; ns=uuid.UUID(tid); seen=set(); rows=[]; parent=None; images=missing=0
    items=[item for f in sorted(files) for item in events(f,tid)]
    for ts,key,role,parts,questions in sorted(items,key=lambda e:datetime.fromisoformat(e[0].replace('Z','+00:00'))):
        if key in seen: continue
        seen.add(key); content=[]
        for part in parts:
            kind=part['type'].lower()
            if kind=='text':
                if part['text']: content.append({'type':'text','text':part['text']})
            elif kind in ('image','local_image'):
                block=image(part.get('path') or part['url']); content.append(block); images+=block['type']=='image'; missing+=block['type']!='image'
            else: raise ValueError('Неизвестный блок: '+kind)
        if questions: content.append({'type':'text','text':json.dumps(questions,ensure_ascii=False)})
        if not content: continue
        mid=str(uuid.uuid5(ns,key)); msg={'role':role,'content':content}
        if role=='assistant': msg.update(id='msg_'+mid.replace('-',''),type='message',model=thread['model'] or 'codex',stop_reason='end_turn',stop_sequence=None,usage={'input_tokens':0,'output_tokens':0})
        elif len(content)==1 and content[0]['type']=='text': msg['content']=content[0]['text']
        rows.append(dict(type=role,message=msg,uuid=mid,parentUuid=parent,sessionId=tid,cwd=cwd,timestamp=ts,version=version,isSidechain=False,userType='external',entrypoint='cli',gitBranch=thread['git_branch'] or '')); parent=mid
    if not rows: raise ValueError('Не найдены реплики')
    rows.append(dict(type='custom-title',customTitle='Codex: '+thread['title'],sessionId=tid))
    return rows,images,missing


def main():
    p=argparse.ArgumentParser(description=__doc__); p.add_argument('count',type=int); args=p.parse_args()
    if args.count<1: p.error('Нужно положительное число чатов')
    root=Path(os.getenv('CODEX_HOME',Path.home()/'.codex')); cwd=str(Path.cwd().resolve()); indexes=sorted(root.glob('state_[0-9]*.sqlite'),key=lambda f:int(f.stem.split('_')[1]))
    if not indexes: p.error('Не найден индекс Codex')
    db=sqlite3.connect(indexes[-1].resolve().as_uri()+'?mode=ro',uri=True); db.row_factory=sqlite3.Row
    cols={r[1] for r in db.execute('pragma table_info(threads)')}; name="coalesce(nullif(name,''),title)" if 'name' in cols else 'title'; recent='coalesce(nullif(recency_at_ms,0),updated_at_ms)' if 'recency_at_ms' in cols else 'updated_at'; model='model' if 'model' in cols else 'null'
    threads=list(db.execute(f"select id,rollout_path,git_branch,{model} as model,{name} as title from threads where cwd=? and archived=0 and source in ('vscode','cli','appServer','app-server') order by {recent} desc,id desc limit ?",(cwd,args.count))); db.close()
    if not threads: p.error('В этом проекте не найдены чаты Codex')
    key = re.sub(r'[^a-zA-Z0-9]', '-', cwd)
    if len(key) > 200: p.error('Хешированные пути проектов пока не поддерживаются')
    out = Path.home()/'.claude'/'projects'/key
    if not out.is_dir() or out.is_symlink(): p.error('Не найдена папка истории текущего проекта')
    files=list((root/'sessions').rglob('rollout-*.jsonl')); version=subprocess.check_output(['claude','--version'],text=True).split()[0]
    for thread in threads:
        tid=str(uuid.UUID(thread['id'])); dest=out/(tid+'.jsonl')
        if dest.exists():
            print(tid, 'уже есть, без изменений'); continue
        selected={f for f in files if f.stem.endswith('-'+tid) or ('-'+tid+'_') in f.stem}; selected.add(Path(thread['rollout_path']))
        rows,images,missing=convert(thread,selected,cwd,version)
        with tempfile.NamedTemporaryFile(mode='w+', encoding='utf8', dir=out, suffix='.tmp') as tmp:
            for row in rows: tmp.write(json.dumps(row,ensure_ascii=False,separators=(',',':'))+'\n')
            tmp.flush(); tmp.seek(0)
            if [json.loads(line) for line in tmp]!=rows: raise ValueError('Ошибка проверки JSONL')
            os.fsync(tmp.fileno())
            try: os.link(tmp.name, dest)
            except FileExistsError:
                print(tid, 'уже есть, без изменений'); continue
        print(tid, f'добавлен, реплик: {len(rows)-1}, картинок: {images}, недоступно: {missing}')


if __name__=='__main__': main()
