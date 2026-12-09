import json,subprocess
from pathlib import Path
p=Path('/Users/prathmesh/inspector/.qa-production/2026-09-16')
m=json.loads((p/'manifest.json').read_text())
identity=json.dumps({'subject':'user_01KJMF6X6BP7812G75Q9S25VX2','email':m['ownerEmail']})
def call(fn,args,auth=True):
 cmd=['./node_modules/.bin/convex','run','--prod',fn,json.dumps(args)]
 if auth: cmd+=['--identity',identity]
 r=subprocess.run(cmd,capture_output=True,text=True,check=True)
 return json.loads(r.stdout) if r.stdout.strip() else None
def save(): (p/'manifest.json').write_text(json.dumps(m,indent=2))
assert len(m['organizations'])==7 and all(o['name'].startswith('QA Pricing 2026-09-16 - ') and o['id'] not in m['untouchedExistingOrganizationIds'] for o in m['organizations'])
for o in m['organizations']:
 if not o.get('overrideApplied'):
  call('userOps/pricing:setPricingOverride',{'organizationId':o['id'],'catalogPlanId':o['catalogPlanId'],'reason':'Internal production QA requested by Prathmesh. Dedicated QA organization only; verify pricing and collaborative editing. Expires automatically after 14 days.','expiresAt':m['overrideExpiresAt']})
  o['overrideApplied']=True;save();print('Applied',o['catalogPlanId'],'to',o['name'],flush=True)
 if not o.get('projectId'):
  o['projectId']=call('projects:createProject',{'organizationId':o['id'],'name':'Pricing QA','description':'Isolated internal QA project for plan limits and collaborative editing.'})
  save();print('Created QA project',o['projectId'],flush=True)
 if not o.get('syncRequested'):
  call('organizationsWorkosNode:internalSyncWorkosOrganization',{'organizationId':o['id']},False)
  o['syncRequested']=True;save()
print('Configured seven QA organizations.',flush=True)
