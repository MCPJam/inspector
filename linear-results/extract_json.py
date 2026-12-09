import sys, json
# CLI --format json can emit SDK console warnings on stdout before the JSON body.
# Recover by scanning for the first line that begins a JSON object and parsing to EOF.
def load(path):
    txt = open(path).read()
    for i, line in enumerate(txt.splitlines()):
        if line.startswith('{'):
            body = "\n".join(txt.splitlines()[i:])
            return json.loads(body)
    raise ValueError("no JSON object found in %s" % path)
if __name__ == "__main__":
    print(json.dumps(load(sys.argv[1]), indent=1)[:2000])
