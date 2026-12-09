import json, subprocess, time
from pathlib import Path
P=Path('/Users/prathmesh/inspector/.qa-production/2026-09-16/team')
BASE=json.loads((P.parent/'manifest.json').read_text())
USERS=[dict(email='paola@mcpjam.com',id='jx70yt6gwctgv0k0fmd2q0dq7n8c6zan',externalId='user_01KZV5SZVK6DBD054C5C7DSJVK'),dict(email='gabriel@mcpjam.com',id='jx77d6g1d7tzy3gyt12tb1ja398a251p',externalId='user_01KYBATSP18FHA0HADA0A1JAXA'),dict(email='sophie@mcpjam.com',id='jx73ny2y1m7z7s81z3d7nwv3718bgk5y',externalId='user_01KZP924HF5X7FJG97Y114MQ7G')]
ADMIN=dict(email=BASE['ownerEmail'],id=BASE['ownerUserId'],externalId='user_01KJMF6X6BP7812G75Q9S25VX2')
def cli(args):
 r=subprocess.run(['./node_modules/.bin/convex']+args,cwd='/Users/prathmesh/mcpjam-backend',text=True,capture_output=True)
 if r.returncode: raise RuntimeError(r.stderr)
 if args[0]=='import': return None
 return json.loads(r.stdout) if r.stdout.strip() else None
def query(body): return cli(['run','--prod','--inline-query',body])
def call(fn,args,user=None):
 cmd=['run','--prod',fn,json.dumps(args)]
 if user: cmd+=['--identity',json.dumps(dict(subject=user['externalId'],email=user['email']))]
 return cli(cmd)
def imp(table,rows):
 if not rows:return
 f=P/(table+'.json');f.write_text(json.dumps(rows,indent=2))
 cli(['import','--prod','--append','--table',table,str(f),'--yes'])
now=int(time.time()*1000)
existing=query('const rows=[];for(const uid of '+json.dumps([u['id'] for u in USERS])+'){rows.push(...await ctx.db.query("organizations").withIndex("by_createdBy",q=>q.eq("createdBy",uid)).collect());}return rows;')
(P/'before-organizations.json').write_text(json.dumps(existing,indent=2))
rows=[]; specs=[]
for u in USERS:
 for b in BASE['organizations']:
  name='QA Pricing 2026-09-16 - '+u['email'].split('@')[0].title()+' - '+b['name'].split(' - ',1)[1]
  specs.append(dict(name=name,owner=u,catalogPlanId=b['catalogPlanId']))
  if not any(o['name']==name for o in existing):rows.append(dict(name=name,description='Dedicated internal production QA requested by Prathmesh. Isolated pricing and collaborative editing tests.',plan='free',catalogPlanId='free_v1',createdBy=u['id'],createdAt=now,updatedAt=now,workosOrgSyncStatus='pending'))
imp('organizations',rows)
found=query('const rows=[];for(const uid of '+json.dumps([u['id'] for u in USERS])+'){rows.push(...await ctx.db.query("organizations").withIndex("by_createdBy",q=>q.eq("createdBy",uid)).collect());}return rows;')
for s in specs:
 matches=[o for o in found if o['name']==s['name']];assert len(matches)==1;s['id']=matches[0]['_id']
assert len(specs)==21
allorgs=specs+[dict(id=b['id'],name=b['name'],owner=ADMIN) for b in BASE['organizations']]
ids=[o['id'] for o in allorgs]
assert not set(ids)&set(BASE['untouchedExistingOrganizationIds'])
existingMembers=query('const rows=[];for(const id of '+json.dumps(ids)+'){rows.push(...await ctx.db.query("organizationMembers").withIndex("by_organization",q=>q.eq("organizationId",id)).collect());}return rows;')
rows=[]
for o in allorgs:
 for u in USERS+[ADMIN]:
  if any(m['organizationId']==o['id'] and m.get('userId')==u['id'] for m in existingMembers):continue
  rows.append(dict(organizationId=o['id'],userId=u['id'],email=u['email'],role='owner' if u['id']==o['owner']['id'] else ('admin' if u==ADMIN else 'member'),addedBy=ADMIN['id'],addedAt=now,workosMembershipSyncStatus='pending'))
imp('organizationMembers',rows)
(P/'manifest.json').write_text(json.dumps(dict(organizations=specs,overrideExpiresAt=BASE['overrideExpiresAt']),indent=2))
for o in specs:
 call('userOps/pricing:setPricingOverride',dict(organizationId=o['id'],catalogPlanId=o['catalogPlanId'],reason='Prathmesh requested dedicated production QA organizations for Paola, Gabriel and Sophie. Scoped internal QA only; expires September 30.',expiresAt=BASE['overrideExpiresAt']),ADMIN)
 projects=query('return await ctx.db.query("projects").withIndex("by_organization",q=>q.eq("organizationId",'+json.dumps(o['id'])+')).collect();')
 o['projectId']=projects[0]['_id'] if projects else call('projects:createProject',dict(organizationId=o['id'],name='Pricing QA',description='Isolated internal QA for plan limits and collaborative editing.'),o['owner'])
 call('organizationsWorkosNode:internalSyncWorkosOrganization',dict(organizationId=o['id']))
 (P/'manifest.json').write_text(json.dumps(dict(organizations=specs,overrideExpiresAt=BASE['overrideExpiresAt']),indent=2))
 print('Configured '+o['name'],flush=True)
for o in BASE['organizations']:call('organizationsWorkosNode:internalSyncWorkosOrganization',dict(organizationId=o['id']))
verification=query('const rows=[];for(const id of '+json.dumps(ids)+'){const o=await ctx.db.get(id);const members=await ctx.db.query("organizationMembers").withIndex("by_organization",q=>q.eq("organizationId",id)).collect();rows.push({id,name:o.name,override:o.pricingOverride,sync:o.workosOrgSyncStatus,members:members.map(m=>({email:m.email,role:m.role,sync:m.workosMembershipSyncStatus}))});}return rows;')
(P/'verification.json').write_text(json.dumps(verification,indent=2))
print(json.dumps(verification),flush=True)
