"""Local operator console. Remote programs and target are fixed, user text travels only on stdin."""
import argparse
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ACTIONS = ('status','test','evolve','rollback','probe')

def run(action, text=''):
    private = json.loads((ROOT / 'private/tibo-admin.json').read_text(encoding='utf-8-sig'))
    alias,container = private['sshAlias'],private['container']
    if action not in ACTIONS or not all(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_.-]{0,90}',x) for x in [alias,container]):
        raise ValueError()
    if action in ('test','evolve') and not 1 <= len(text.strip()) <= 320:
        raise ValueError('请输入 1 至 320 字。')
    data = subprocess.run(['ssh','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
                           '-o','ConnectTimeout=8','-o','ForwardAgent=no','-o','ClearAllForwardings=yes',
                           alias,'sudo','-n','docker','exec','-i',container,'node','maintain.mjs',action],
                          input=text.strip().encode('utf-8'), capture_output=True,timeout=45)
    if data.returncode:
        raise RuntimeError()
    value = data.stdout.decode('utf-8').strip()
    if action=='rollback':
        if not re.fullmatch('[a-f0-9]{16}',value):
            raise ValueError()
        print('已切换至',value)
        return
    result=json.loads(value)
    if action=='status':
        print('Tibo ·',result['model'],result['effort'],' · 版本',result['version'],' · 快速回复',result['branches'],'条')
    elif action=='probe':
        print('真实模型响应',result['ms'],'ms，未向广场发言。')
    elif action=='test':
        print('离线试答',result['reply'])
    elif action=='evolve':
        print('当前版本',result['version'])
        for rule in result['rules']:
            print('开头' if rule['op']=='starts' else '相等',rule['match'],'→',rule['reply'])

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=ACTIONS,nargs='?')
    args=parser.parse_args()
    if args.action:
        run(args.action,input() if args.action in ('test','evolve') else '')
        return
    run('status')
    while True:
        print('\n1 修改快速回复    2 本地规则试答    3 回退上次修改    4 模型连通测试    0 关闭')
        choice=input('选择 > ').strip()
        if choice in ('','0'):
            break
        if choice=='1':
            print('提交后会使用 Terra 编写回复分支，校验成功即生效。只输入维护要求，请勿提供隐私信息。')
            goal=input('例如，当有人说“周五快乐”时，用一句鸭子笑话回应 > ')
            if goal.strip():
                run('evolve',goal)
        elif choice=='2':
            run('test',input('模拟提问（不会发布到广场） > '))
        elif choice=='3':
            run('rollback')
        elif choice=='4':
            run('probe')
if __name__=='__main__':
    try:
        main()
    except (EOFError,KeyboardInterrupt):
        pass
    except Exception:
        raise SystemExit('操作未确认。请重新查看版本，并核对 SSH 连接、预算及规则内容。')
