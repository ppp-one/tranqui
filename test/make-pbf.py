# Writes the stand-in sources of test/make-sources.mjs as a real .osm.pbf file, for testing build/osm.mjs.
# Needs pyosmium (pip install osmium). Usage: python3 test/make-pbf.py SOURCES_DIR
import json, sys, os, osmium

src = sys.argv[1]
streets = json.load(open(os.path.join(src, 'streets.json')))['elements']
places = json.load(open(os.path.join(src, 'places.json')))['elements']
nodes, ways = {}, {}
for e in streets + places:
    if e['type'] == 'node':
        nodes[e['id']] = e
    elif 'nodes' in e:
        ways[e['id']] = e
    else:                                   # Overpass way with only a centre: make a small closed square around it
        c, d, ids = e['center'], .0002, []
        for k, (dy, dx) in enumerate([(-d, -d), (-d, d), (d, d), (d, -d)]):
            nid = 900000 + e['id'] * 10 + k
            nodes[nid] = {'id': nid, 'lat': c['lat'] + dy, 'lon': c['lon'] + dx}
            ids.append(nid)
        ways[e['id']] = {'id': e['id'], 'nodes': ids + ids[:1], 'tags': e['tags']}

# Outside the area: must not appear in the build
nodes[990001] = {'id': 990001, 'lat': 41.60, 'lon': 2.50, 'tags': {'highway': 'traffic_signals'}}
nodes[990002] = {'id': 990002, 'lat': 41.61, 'lon': 2.51}
nodes[990003] = {'id': 990003, 'lat': 41.62, 'lon': 2.52, 'tags': {'name': 'Far Café', 'amenity': 'cafe'}}
ways[990010] = {'id': 990010, 'nodes': [990001, 990002], 'tags': {'highway': 'primary', 'name': 'Far Road'}}
# Not a street: must not become one
ways[990011] = {'id': 990011, 'nodes': [1000, 1001], 'tags': {'railway': 'rail', 'name': 'Línia R2'}}
# A named point with no category, and a bus stop (not a place)
nodes[980001] = {'id': 980001, 'lat': 41.3875, 'lon': 2.1525, 'tags': {'name': 'Linguaschools', 'website': 'https://example.org'}}
nodes[980002] = {'id': 980002, 'lat': 41.3876, 'lon': 2.1526, 'tags': {'name': 'Parada Fila 2', 'highway': 'bus_stop'}}
# A school drawn as a relation of two untagged ways
sq = [(41.3880, 2.1560), (41.3880, 2.1570), (41.3888, 2.1570), (41.3888, 2.1560)]
for k, (la, lo) in enumerate(sq):
    nodes[981000 + k] = {'id': 981000 + k, 'lat': la, 'lon': lo}
ways[981100] = {'id': 981100, 'nodes': [981000, 981001, 981002]}
ways[981101] = {'id': 981101, 'nodes': [981002, 981003, 981000]}
relations = {981200: {'id': 981200, 'members': [('w', 981100, 'outer'), ('w', 981101, 'outer')],
                      'tags': {'type': 'multipolygon', 'amenity': 'school', 'name': 'Escola Relació', 'addr:street': 'Carrer Fila 2', 'addr:housenumber': '40'}}}
# Many plain nodes, so the file has several data blocks
for i in range(20000):
    nodes[2000000 + i] = {'id': 2000000 + i, 'lat': 41.70 + i * 1e-6, 'lon': 2.60}

h = osmium.io.Header()
h.set('osmosis_replication_timestamp', '2026-12-16T21:00:00Z')
out = os.path.join(src, 'area.osm.pbf')
if os.path.exists(out):
    os.remove(out)
w = osmium.SimpleWriter(out, header=h)
for i in sorted(nodes):
    n = nodes[i]
    w.add_node(osmium.osm.mutable.Node(id=i, location=(n['lon'], n['lat']), tags=n.get('tags', {})))
for i in sorted(ways):
    wy = ways[i]
    w.add_way(osmium.osm.mutable.Way(id=i, nodes=wy['nodes'], tags=wy.get('tags', {})))
for i in sorted(relations):
    r = relations[i]
    w.add_relation(osmium.osm.mutable.Relation(id=i, members=r['members'], tags=r['tags']))
w.close()
print('wrote', out, os.path.getsize(out), 'bytes,', len(nodes), 'nodes,', len(ways), 'ways,', len(relations), 'relations')
