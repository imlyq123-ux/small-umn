"""opreload.py DIR : writes the preload list into DIR/index.html from the import graph and the data files the modules fetch"""
import re,sys,os
d=sys.argv[1];seen=[];q=['app.js']
while q:
    f=q.pop(0)
    if f in seen:continue
    seen.append(f)
    if f.startswith('vendor'):continue
    s=open(f'{d}/{f}').read()
    for m in re.findall(r"^(?:import|export)[^;]*?from '\./([^']+)'",s,re.M):q.append(m)
data=[]
for f in seen:
    if f.startswith('vendor'):continue
    s=open(f'{d}/{f}').read()
    for m in re.findall(r"'(?:\./)?([\w/]+\.(?:json\.gz|json|bin\.gz|bin))'",s):
        if os.path.exists(f'{d}/{m}') and m not in data:data.append(m)
L=[f'<link rel="modulepreload" href="./{f}">' for f in seen if f!='app.js']+[f'<link rel="preload" as="fetch" crossorigin href="./{f}">' for f in data]
b='<!-- Everything app.js will ask for, so that nothing waits for something else to be read first -->\n'+'\n'.join(L)+'\n<!-- end of list -->\n'
p=f'{d}/index.html';s=open(p).read();s=re.sub(r'<!-- Everything app\.js will.*?<!-- end of list -->\n','',s,flags=re.S)
s=s.replace('<link rel="stylesheet" href="./styles.css">\n','<link rel="stylesheet" href="./styles.css">\n'+b);open(p,'w').write(s);print(len(L),data)
