import json,sys
for name in sys.argv[1:]:
    r=json.load(open(f'/workspace/bili-archive/spikes/hook/data/runs/{name}.json'))
    print('=====',name,'playing',r['playing'],r.get('seek'),'bridge',r['bridge'])
    print('state',json.dumps(r.get('state'),ensure_ascii=False)[:400])
    print('sim aborted',r.get('sim',{}).get('aborted',[])[:5])
    for e in r['events']:
        if e['type'] in ('hook-installed','init-set','worker-new','rtc-new','mse-addsb','dom-replace') or (e['type']=='media' and e['name'] in ('playing','error','loadedmetadata','seeking','seeked','waiting')) or (e.get('kind') and e.get('kind') not in ('placeholder','media')):
            print(' ',json.dumps(e,ensure_ascii=False)[:260])
    seg=[e for e in r['events'] if e.get('kind') in ('placeholder','media')]
    gm=[e for e in r['events'] if e['type']=='gm' and 'track' in e['url']]
    print('  hook-seen segment reqs:',len(seg),'by type',{t:sum(1 for e in seg if e['type']==t) for t in ('xhr','fetch')})
    net=[n for n in r['net'] if ('.m4s' in n['url'] or 'bili-archive.invalid' in n['url']) and n['method']!='OPTIONS']
    print('  net segment reqs:',len(net),'bytes',sum(n.get('bytes') or 0 for n in net))
    if gm:
        tot=sum(e['bytes'] for e in gm); rtt=sum(e['rtt'] for e in gm)
        print(f'  gm calls {len(gm)} bytes {tot} sum_rtt {rtt:.0f}ms -> {tot/1e6/(rtt/1000 or 1):.1f} MB/s serial-equivalent; decode sum {sum(e["decode"] for e in gm):.0f}ms')
