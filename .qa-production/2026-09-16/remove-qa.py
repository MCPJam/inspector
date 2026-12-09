import json,subprocess
from pathlib import Path
p=Path('/Users/prathmesh/inspector/.qa-production/2026-09-16')
a=json.loads((p/'manifest.json').read_text()); b=json.loads((p/'team/manifest.json').read_text())
owner={'email':a['ownerEmail'],'externalId':'user_01KJMF6X6BP7812G75Q9S25VX2'}
orgs=[dict(o,owner=owner) for o in a['organizations']]+b['organizations']
assert len(orgs)==28 and len(set(o['id'] for o in orgs))==28
assert not set(o['id'] for o in orgs)&set(a['untouchedExistingOrganizationIds'])
def cli(args):
 r=subprocess.run(['./node_modules/.bin/convex']+args,cwd='/Users/prathmesh/mcpjam-backend',capture_output=True,text=True)
 if r.returncode:raise RuntimeError(r.stderr)
 return json.loads(r.stdout) if r.stdout.strip() else None
def q(body):return cli(['run','--prod','--inline-query',body])
def call(fn,args,u):return cli(['run','--prod',fn,json.dumps(args),'--identity',json.dumps({'subject':u['externalId'],'email':u['email']})])
ids=[o['id'] for o in orgs]
body='const out=[];for(const id of '+json.dumps(ids)+'){const o=await ctx.db.get(id);out.push({id,name:o?.name,subscription:!!o?.stripeSubscriptionId,projects:(await ctx.db.query("projects").withIndex("by_organization",q=>q.eq("organizationId",id)).collect()).map(p=>({id:p._id,name:p.name}))});}return out;'
before=q(body);(p/'deletion-before.json').write_text(json.dumps(before,indent=2))
for row in before:
 spec=next(o for o in orgs if o['id']==row['id'])
 if row.get('name'):
  assert row['name']==spec['name'] and row['name'].startswith('QA Pricing 2026-09-16 - ')
  assert not row['subscription'],'Unexpected real subscription; stop for review'
log=[]
for row in before:
 spec=next(o for o in orgs if o['id']==row['id'])
 if not row.get('name'):continue
 for project in row['projects']:call('projects:deleteProject',{'projectId':project['id']},spec['owner'])
 call('organizations:deleteOrganization',{'organizationId':row['id']},spec['owner'])
 log.append({'id':row['id'],'name':row['name'],'deleted':True});(p/'deletion-log.json').write_text(json.dumps(log,indent=2));print('Deleted '+row['name'],flush=True)
after=q('const rows=[];for(const id of '+json.dumps(ids)+'){rows.push({id,exists:!!await ctx.db.get(id),members:(await ctx.db.query("organizationMembers").withIndex("by_organization",q=>q.eq("organizationId",id)).collect()).length,projects:(await ctx.db.query("projects").withIndex("by_organization",q=>q.eq("organizationId",id)).collect()).length});}return rows;')
assert all(not r['exists'] and r['members']==0 and r['projects']==0 for r in after)
(p/'deletion-verification.json').write_text(json.dumps(after,indent=2));print('Verified all 28 QA orgs, memberships, and projects removed.',flush=True)
