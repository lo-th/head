import * as THREE from 'three/webgpu';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

import { 
    texture, uniform, vec3, uv, mix, positionLocal, Fn, pmremTexture, shadow, mul, float,
    vec4, storage, If, instanceIndex, objectWorldMatrix, color, screenUV, attribute 
} from 'three/tsl';

import { textures, MT } from './GNMTexture.js';
import { SAMPLE_IMAGE } from './GNMFaceFitter.js';

import { HeadGPU } from './tsl/HeadGPU.js';

/**
 * GNMScene — renders the GNM parametric head and animates it.
 *
 * Owns the Three.js mesh (positions streamed from GNMHeadModel), the material
 * modes, wireframe / landmark / skeleton overlays, per-component visibility,
 * gaze tracking, and the animation drivers (expression tour, identity morph,
 * component pulse, idle sway, turntable).
 */

 // https://arxiv.org/html/2607.23687v1

const WORLD_HEAD_Y = -0.2;
const WORLD_HEAD_Z = 0;

const PI = 3.14159265358979323846;//Math.PI;
const torad = PI / 180;
const todeg = 180 / PI;

// Per-vertex material palette (indexed by material_id from the exporter:
// skin, teeth, gums, tongue, scleras, irises, pupils).
const MATERIAL_COLORS = [
    '#d9a183',// skin
    '#f2eddc',// white tooth
    '#c4726b',// red mouth
    '#b44f48',// dark red
    '#f4f2ec',// eye white
    '#5d4630',// eye brow
    '#100e0d',// eye black
];

const JOINT_LABELS = ['neck', 'head', 'left eye', 'right eye'];

// Indices into JOINT_LABELS, used by the face tracker to drive head and gaze.
const HEAD_JOINT = 1;
const EYE_JOINTS = [2, 3];

// How often a tracked face refreshes the control panel's sliders.
const TRACKED_SYNC_INTERVAL_MS = 250;

const TOUR_FADE_SECONDS = 0.9;
const TOUR_HOLD_SECONDS = 1.3;
const MORPH_FADE_SECONDS = 1.6;
const MORPH_HOLD_SECONDS = 0.9;

export class GNMScene extends THREE.Group {

    constructor( model, samplers, scene, camera, renderer, pool, dirLight ) {

        super()

        this.useRealBone = true;

        this.scene = scene;
        this.dirLight = dirLight
        this.pool = pool
        this.camera = camera;
        this.renderer = renderer;
        this.model = model;
        this.samplers = samplers;

        this.model._useRealBone = this.useRealBone;

        // View state.
        this.materialMode = 'texture';
        this.visibleComponents = [true, true, true, true]//
        this.originalComponents = new Array(model.meta.componentNames.length).fill( true );
        //this.visibleComponents = []//new Array(model.meta.componentNames.length).fill( true );

        // Tracking / animation state.
        this.eyesFollowCamera = true;
        this.headFollowsCamera = true;
        this.idleSway = false;
        this.turntable = false;
        this.animationSpeed = 2;
        this.tour = null; // {phase, t, classIndex}
        this.morph = null; // {phase, t}
        this.pulse = null; // {kind: 'identity'|'expression', index, base}
        this.pulseEnabled = false;
        this._pulseTime = 0;
        this._time = 0;
        this._smoothedRotations = new Float32Array(model.numJoints * 3);

        this.lastComputeMs = 0;
        /** Called when identity/expression change from inside the scene. */
        this.onModelChanged = null;
        /** Called with a status string (e.g. current tour expression). */
        this.onStatus = null;

        // The entry point owns the UI. This keeps the model scene independent of
        // one UI renderer and lets the same head run in focused samples.
        this.spatialUI = null;

        // Set by the entry point when photo / webcam fitting is wired up. Ticked
        // from `update` rather than its own rAF so it survives entering XR.
        this.faceFitter = null;
        this.faceTracking = false;
        this._preTrackingState = null;
        this._lastTrackedNotify = 0;

    }

    async switchEye(name){

        await this.pool.loadEye(name);

        this.eyeInteriorMaterial.map = textures['eye'+name+'_c']
        this.eyeInteriorMaterial.normalMap = textures['eye'+name+'_n']

    }

    async switchMap(name){

        await this.pool.loadSkin(name);

        this.skinMaterial.thicknessNode = texture( textures['skin'+name+'_s'] )//.mul( vec3( 0.8, 0.43, 0.37 ) );
        this.skinMaterial.thicknessColorNode = texture( textures['skin'+name+'_sss'] )//.mul( vec3( 0.8, 0.43, 0.37 ) );
        this.skinMaterial.map = textures['skin'+name+'_c']
        this.skinMaterial.normalMap = textures['skin'+name+'_n']
        this.skinMaterial.roughnessMap =textures['skin'+name+'_r']
        this.skinMaterial.sheenColorMap = textures['skin'+name+'_sss']
        


    }

    async init() {

        //this.HGPU = new HeadGPU( this.model, this.renderer )

        const model = this.model;


        // The head + overlays live under `anchor`, which is presented by the
        // current ModelViewer API after the first geometry update.
        this.anchor = new THREE.Group();
        this.anchor.position.set(0, WORLD_HEAD_Y, WORLD_HEAD_Z);
        this.add(this.anchor);


        // GNM geometry. With UVs the mesh carries a few hundred extra vertices,
        // split off at the texture seams; without them it is the model 1:1.
        const geometry = new THREE.BufferGeometry();
        this.positionAttribute = new THREE.BufferAttribute( new Float32Array(model.numRenderVertices * 3), 3 );
        this.positionAttribute.setUsage( THREE.DynamicDrawUsage );
        geometry.setAttribute('position', this.positionAttribute);
        //geometry.setAttribute( 'color', new THREE.BufferAttribute(this._buildMaterialColors(), 3) );
        if(model.hasUvs) {
            geometry.setAttribute( 'uv', new THREE.BufferAttribute(model.vertexUvs, 2) );
        }
        //this._regionColors = null; // built lazily for the regions mode
        this._regionColors = new THREE.BufferAttribute( this._buildRegionColors(), 3 );
        geometry.setAttribute('color', this._regionColors);
        // Skin triangles come first so the textured mode can draw them as their
        // own group; the eyes, teeth and tongue have their own UV squares and are
        // not in the skin texture.
        this.fullIndex = new THREE.BufferAttribute(this._buildIndex(), 1);
        geometry.setIndex(this.fullIndex);

        this.geometry = geometry;

        

        //this._setupMaterialAttributes()

        this._applyGroups(this.groupId);
        //this._applyGroupsFull()

        this.materials = {
            studio: new THREE.MeshStandardMaterial({
                vertexColors: true,
                roughness: 0.58,
                metalness: 0.02,
                polygonOffset: true,
                polygonOffsetFactor: 1,
                polygonOffsetUnits: 1,
            }),
            clay: new THREE.MeshStandardMaterial({
                color: 0xb9b2aa,
                roughness: 0.82,
                metalness: 0.0,
                polygonOffset: true,
                polygonOffsetFactor: 1,
                polygonOffsetUnits: 1,
            }),
            normals: new THREE.MeshNormalMaterial({
                polygonOffset: true,
                polygonOffsetFactor: 1,
                polygonOffsetUnits: 1,
            }),
            regions: new THREE.MeshStandardMaterial({
                vertexColors: true,
                roughness: 0.75,
                metalness: 0.0,
                polygonOffset: true,
                polygonOffsetFactor: 1,
                polygonOffsetUnits: 1,
            }),
        };

        // Textured mode. The map only covers the skin, so the mesh is drawn as two
        // groups: skin with the texture, everything else with the studio palette.
        // Registered only once a texture actually loads.
        this.skinMaterial = new THREE.MeshSSSNodeMaterial({
            ior:1.44,
            roughness: 0.8,
            metalness: 0.0,
            polygonOffset: true,
            polygonOffsetFactor: 1,
            polygonOffsetUnits: 1,
            shadowSide:THREE.DoubleSide,
            map:textures['skin'+MT+'_c'],
            normalMap: textures['skin'+MT+'_n'],
            roughnessMap: textures['skin'+MT+'_r'],
            //metalnessMap:textures['skin'+MT+'_s'],
            //specularColorMap: textures['skin'+MT+'_s'],

            normalScale: new THREE.Vector2(0.4,-0.4),
            specularIntensity:1.5,

            sheenColorMap:textures['skin'+MT+'_sss'],
            sheenColor: new THREE.Color(0xffffff),//0xd6a292
            sheen: 1.0,
            sheenRoughness:0.8,

            //sssMap: textures['sss'],


            aoMap:textures.skin_ao,

        });

        //this.skinMaterial.roughnessNode = texture( textures['skin'+MT+'_r'] )//.mul( 0.8 );
        this.skinMaterial.thicknessNode = texture( textures['skin'+MT+'_s'] )//.mul( vec3( 0.8, 0.43, 0.37 ) );
        //this.skinMaterial.thicknessNode = texture( textures['sss'] )//.mul( vec3( 0.8, 0.43, 0.37 ) );
        this.skinMaterial.thicknessColorNode = texture( textures['skin'+MT+'_sss'] )//.mul( vec3( 0.8, 0.43, 0.37 ) );
        this.skinMaterial.thicknessDistortionNode = uniform( 0.23 );//0.1
        this.skinMaterial.thicknessAmbientNode = uniform( 0.2 );//0.4
        this.skinMaterial.thicknessAttenuationNode = uniform( 0.4 );//0.8
        this.skinMaterial.thicknessPowerNode = uniform( 2.0 );//2
        this.skinMaterial.thicknessScaleNode = uniform( 0.6 );//16

       // console.log( this.skinMaterial)

        const envNodeAvecOmbre = Fn(() => {
            // Échantillonne automatiquement le `scene.environment` configuré
            const envGlobal = pmremTexture(this.scene.environment);

            // Récupère la valeur de l'ombre en temps réel (0.0 = ombre totale, 1.0 = pleine lumière)
            const facteurOmbre = shadow(this.dirLight);
            const attenuation = facteurOmbre.mix(float(0.25), float(1.0));

            

            // OPTION A : Masquage total de l'envMap dans l'ombre
            return mul(envGlobal, attenuation);

            // OPTION B (Recommandée) : Conserver un léger résidu d'envMap (ex: 15%) pour éviter le noir absolu
            // const ombreMinimum = float(0.15);
            // const attenuation = mix(ombreMinimum, float(1.0), facteurOmbre);
            // return mul(envGlobal, attenuation);
        });

        this.skinMaterialInside = this.skinMaterial.clone()
        this.skinMaterialInside.envNode = envNodeAvecOmbre()


        this.teethMaterial = new THREE.MeshStandardNodeMaterial({
            roughness: 0.3,
            metalness: 0.0,
            map:textures.mouth_c,
            normalMap: textures.mouth_n,
            shadowSide:THREE.DoubleSide,
            normalScale: new THREE.Vector2(0.4,-0.4),
            envMapIntensity: 0.25
        });

        this.teethMaterial.envNode = envNodeAvecOmbre()

        this.tongueMaterial = new THREE.MeshStandardNodeMaterial({
            roughness: 0.3,
            metalness: 0.0,
            map:textures.tongue_c,
            normalMap: textures.tongue_n,
            shadowSide:THREE.FrontSide,
            normalScale: new THREE.Vector2(0.2,-0.2),
            envMapIntensity: 0.25
        });

        this.tongueMaterial.envNode = envNodeAvecOmbre()

        this.eyeInteriorMaterial = new THREE.MeshStandardNodeMaterial({
            roughness: 0.3,
            metalness: 0.0,
            map:textures.eye01_c,
            normalMap:textures.eye01_n,
            shadowSide:THREE.DoubleSide,
            //envMapIntensity: 2
        });

        //const localY = positionLocal.y;
        //const shadowGradient = mix( 0.2, 1.0, localY.remapClamp( 0.1, 0.45 ) );

        /*const vUv = uv();
        const yCoord = vUv.y;
        const shadowGradient = mix( 1.0, 0.2, yCoord.remapClamp( 0.5, 0.8 ) );
        this.eyeInteriorMaterial.colorNode = texture( textures.eye01_c ).rgb.mul( shadowGradient );*/
        //this.eyeInteriorMaterial.emissiveNode = texture( textures.eye_c ).rgb.mul( 0.15 );

        this.eyeExterior = new THREE.MeshPhysicalMaterial({
            ior:1.376,
            roughness: 0.0,
            metalness: 0.0,
            transparent: true,
            transmission:true,
            thickness:0.0002,
            alphaToCoverage:true,
            premultipliedAlpha:true,
            clearcoat:1.0,
            opacity:1.0,
            shadowSide:THREE.BackSide,
            envMapIntensity: 2.0

            /*polygonOffset: true,
            polygonOffsetFactor: 1,
            polygonOffsetUnits: 1,*/
            //shadowSide:THREE.DoubleSide
        });



        this.matArray = [ this.skinMaterial, this.teethMaterial, this.tongueMaterial, this.eyeInteriorMaterial, this.eyeExterior, this.skinMaterialInside ]

        if( this.useRealBone ){

            const zero = 0;

            // 1. Calculer la Bind Pose initiale
            this.model.computeBindPose(this.positionAttribute.array);

            // 2. Attributs skinIndex et skinWeight
            const { skinIndices, skinWeights } = model.getThreeSkinningAttributes();
            geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
            geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

            // 3. Création des THREE.Bone
            this.bones = [];
            for (let j = 0; !(j >= model.numJoints); j++) {
                const bone = new THREE.Bone();
                bone.name = JOINT_LABELS[j] || `joint_${j}`;
                this.bones.push(bone);
            }

            for (let j = 1; !(j >= model.numJoints); j++) {
                const parentIdx = model.jointParents[j];
                this.bones[parentIdx].add(this.bones[j]);
            }

            // 4. Créer le SkinnedMesh et attacher l'os racine
            this.mesh = new THREE.SkinnedMesh(geometry, this.matArray);
            this.mesh.frustumCulled = false;
            this.mesh.name = 'GNM Head';
            this.mesh.castShadow = true;
            this.mesh.receiveShadow = true;

            this.mesh.add(this.bones[zero]);
            this.anchor.add(this.mesh);

            // 5. Positionner les os en Bind Pose, mettre à jour les matrices monde, PUIS bind()
            this.skeleton = new THREE.Skeleton(this.bones);
            this._updateBoneBindPositions();
            this.anchor.updateMatrixWorld(true);
            this.mesh.bind(this.skeleton);

            // 6. SkeletonHelper dans la scène principale (this) pour éviter tout double offset
            this.skeletonHelper = new THREE.SkeletonHelper(this.mesh);
            this.skeletonHelper.visible = false;
            this.add(this.skeletonHelper);

            

        } else {


            this.mesh = new THREE.Mesh( geometry, this.matArray );
            this.mesh.frustumCulled = false;
            this.mesh.name = 'GNM Head';

            this.mesh.castShadow = true;
            this.mesh.receiveShadow = true;
            this.anchor.add(this.mesh);

            // LANDMARK point

            const landmarkCount = model.landmarkIndices.length / 3;
            this.landmarkPoints = new Float32Array(landmarkCount * 3);
            this.landmarkMesh = new THREE.InstancedMesh(
                new THREE.SphereGeometry(0.0021, 10, 8),
                new THREE.MeshBasicMaterial({ color: 0x2fe3a8 }),
                landmarkCount
            );
            this.landmarkMesh.frustumCulled = false;
            this.landmarkMesh.visible = false;
            //this.landmarkMesh.xb = {pointerEvents: 'none'}; // overlay, not a target
            this.anchor.add(this.landmarkMesh);

            // JOINT

            this.jointMesh = new THREE.InstancedMesh(
                new THREE.SphereGeometry(0.0055, 12, 10),
                new THREE.MeshBasicMaterial({ color: 0xffb037, depthTest: false }),
                model.numJoints
            );
            this.jointMesh.renderOrder = 10;
            this.jointMesh.frustumCulled = false;
            const bonePositions = new Float32Array((model.numJoints - 1) * 2 * 3);
            this.boneAttribute = new THREE.BufferAttribute(bonePositions, 3);
            this.boneAttribute.setUsage(THREE.DynamicDrawUsage);
            const boneGeometry = new THREE.BufferGeometry();
            boneGeometry.setAttribute('position', this.boneAttribute);
            this.boneLines = new THREE.LineSegments(
                boneGeometry,
                new THREE.LineBasicMaterial({
                    color: 0xffb037,
                    depthTest: false
                })
            );
            this.boneLines.renderOrder = 10;
            this.boneLines.frustumCulled = false;
            this.skeletonGroup = new THREE.Group();
            this.skeletonGroup.add(this.jointMesh, this.boneLines);
            this.skeletonGroup.visible = false;
            //this.skeletonGroup.xb = {pointerEvents: 'none'}; // overlay, not a target
            this.anchor.add(this.skeletonGroup);

            /*const key = new THREE.DirectionalLight(0xfff1e0, 2.6);
            key.position.set(0.7, 2.3, 0.9);
            const fill = new THREE.DirectionalLight(0xbdd2ff, 1.0);
            fill.position.set(-1.1, 1.4, 0.4);
            const rim = new THREE.DirectionalLight(0xffffff, 1.6);
            rim.position.set(-0.2, 1.9, -1.4);
            const hemisphere = new THREE.HemisphereLight(0x93a4c0, 0x40382f, 0.9);
            for (const light of [key, fill, rim]) {
                light.target.position.set(0, WORLD_HEAD_Y, WORLD_HEAD_Z);
                this.add(light.target);
                this.add(light);
            }
            this.add(hemisphere);*/

        }


       

        // First shape.
        this.model.dirty = true;
        this._refreshGeometry();
        //this._refrestNormal()

        //this.anchor.position.set(0, WORLD_HEAD_Y, WORLD_HEAD_Z);
        //this.add( this.anchor )

        this.ready = true

        // Now that geometry exists, wrap it in the ModelViewer pedestal.
        //this._setupModelViewer();

        // Build controls only after the first valid head geometry exists. A UI
        // setup problem must not leave the model with an empty vertex buffer.
        //this.spatialUI?.build();
    }

    // FOR REAL BONES

    // Appelé UNIQUEMENT à l'init ou quand l'identité change (modifie la forme du crâne)
    _updateBoneBindPositions() {

        const zero = 0;
        const one = 1;
        const two = 2;

        const model = this.model;
        const jointsBind = model._jointsBind;
        const parents = model.jointParents;

        for (let j = 0; !(j >= model.numJoints); j++) {
            const bone = this.bones[j];
            const o = j * 3;
            if (j === zero) {
                bone.position.set(
                    jointsBind[zero],
                    jointsBind[one],
                    jointsBind[two]
                );
            } else {
                const po = parents[j] * 3;
                bone.position.set(
                    jointsBind[o] - jointsBind[po],
                    jointsBind[o + one] - jointsBind[po + one],
                    jointsBind[o + two] - jointsBind[po + two]
                );
            }
            bone.quaternion.identity();
        }

        this.anchor.updateMatrixWorld(true);
        this.skeleton.calculateInverses();

    }

    // Appelé à chaque frame pour animer les os

    _syncBonesFromModel() {

        const zero = 0;
        const one = 1;
        const two = 2;

        const model = this.model;
        const jointsBind = model._jointsBind;
        const rotations = model.rotations;
        const trans = model.translation;

        // Appliquer uniquement la translation et les rotations sur les bones (0 allocation GPU)
        const rootBone = this.bones[zero];
        rootBone.position.set(
            jointsBind[zero] + trans[zero],
            jointsBind[one] + trans[one],
            jointsBind[two] + trans[two]
        );

        const axis = new THREE.Vector3();
        for (let j = 0; !(j >= model.numJoints); j++) {
            const o = j * 3;
            const rx = rotations[o];
            const ry = rotations[o + one];
            const rz = rotations[o + two];
            const angle = Math.hypot(rx, ry, rz);

            if (angle > 0.000001) {
                axis.set(rx / angle, ry / angle, rz / angle);
                this.bones[j].quaternion.setFromAxisAngle(axis, angle);
            } else {
                this.bones[j].quaternion.identity();
            }
        }

        this.anchor.updateMatrixWorld(true);

    }


    _setupMaterialAttributes() {

        const materialId = this.model.materialId; // Votre tableau de 7 composants
        const numVertices = this.model.numVertices;
        const numRenderVertices = this.model.numRenderVertices;
        const uvSource = this.model.uvSource;

        // Création d'un tableau Float32 (1 valeur par sommet de rendu)
        const matIdAttribute = new Float32Array(numRenderVertices);

        for (let i = 0; i < numRenderVertices; i++) {
            // Si c'est un sommet dupliqué par les UV, on retrouve son ID d'origine via uvSource
            const originalIndex = (this.model.hasUvs && i >= numVertices) ? uvSource[i] : i;
            matIdAttribute[i] = materialId[originalIndex];

            console.log( originalIndex )
        }

        // On injecte cet attribut personnalisé dans la géométrie Three.js
        this.geometry.setAttribute('aMaterialId', new THREE.BufferAttribute(matIdAttribute, 1));

    }



    /**
     * Presents the generated head through ModelViewer, then places its centered
     * origin at the intended world position. ModelViewer creates its current
     * rotation and translation surfaces from the computed content bounds.
     */
    _setupModelViewer() {

        const viewer = this.modelViewer;
        viewer.setContent(this.anchor);
        viewer.position.set(0, WORLD_HEAD_Y, WORLD_HEAD_Z);
        this._modelViewerHomeY = viewer.position.y;
        
    }

    /** Maps a render vertex back to the model vertex it was split from. */
    _sourceVertex(v) {

        return this.model.hasUvs ? this.model.uvSource[v] : v;

    }

    /**
     * Index buffer with every skin triangle first, then everything else, so the
     * two can be drawn as separate groups. Sets _skinIndexCount to the split.
     */

    remapID(n) {

        let v = n
        if(n===0) v = 0
        else {

            v = 4
            if(n===1) v = 2 // langue

            if(n===2) v = 1 // gensive bas
            if(n===3) v = 1 // gensive haut
            if(n>10 && n<43) v = 1 // dent

            if(n===4) v = 5 // interieur bouche

            if(n===5) v = 3 // oeil intern droit
            if(n===6) v = 3 // oeil intern gauche

            if(n===7) v = 4 // oeil extern droit
            if(n===8) v = 4 // oeil extern gauche
            if(n===9) v = 4 // oeil extern gauche back
            if(n===10) v = 4 // oeil extern gauche back

        }


        return v


    }

    _buildIndex() {

        const model = this.model;
        const triangles = model.hasUvs ? model.uvTriangles : model.triangles;
        
        if (!triangles) return Uint32Array.from([]);

        const numTriangles = triangles.length / 3;
        const visited = new Uint8Array(numTriangles); // Marqueur pour ne pas traiter deux fois une face
        const vertexToTriangles = {}; // Table de correspondance pour trouver les voisins

        // 1. Indexation : On associe chaque sommet UV aux triangles qui l'utilisent
        for (let t = 0; t < numTriangles; t++) {
            const i0 = triangles[t * 3];
            const i1 = triangles[t * 3 + 1];
            const i2 = triangles[t * 3 + 2];

            if (!vertexToTriangles[i0]) vertexToTriangles[i0] = [];
            if (!vertexToTriangles[i1]) vertexToTriangles[i1] = [];
            if (!vertexToTriangles[i2]) vertexToTriangles[i2] = [];

            vertexToTriangles[i0].push(t);
            vertexToTriangles[i1].push(t);
            vertexToTriangles[i2].push(t);
        }

        const islands = [];

        // 2. Algorithme de parcours (BFS) pour regrouper les faces connectées par leurs UV
        for (let t = 0; t < numTriangles; t++) {
            if (visited[t]) continue;

            const island = [];
            const queue = [t];
            visited[t] = 1;

            while (queue.length > 0) {
                const currentTri = queue.shift();
                island.push(currentTri);

                // On regarde les 3 sommets du triangle actuel
                for (let j = 0; j < 3; j++) {
                    const vertex = triangles[currentTri * 3 + j];
                    const neighborTriangles = vertexToTriangles[vertex];

                    // On ajoute tous les triangles voisins qui partagent ce même sommet UV
                    for (let n = 0; n < neighborTriangles.length; n++) {
                        const neighbor = neighborTriangles[n];
                        if (!visited[neighbor]) {
                            visited[neighbor] = 1;
                            queue.push(neighbor);
                        }
                    }
                }
            }
            islands.push(island);
        }

        // 3. Tri des îlots par taille décroissante pour identifier automatiquement les composants :
        // Généralement : L'îlot le plus grand = la Peau, suivi de la Bouche, la Langue, puis les Yeux.
        islands.sort((a, b) => b.length - a.length);

        // 4. Reconstruction du tableau d'indices trié pour Three.js et application des groupes
        this.groupId = []
        //this.groupNoSkin = []
        let concatenatedIndices = [];
        let currentOffset = 0;

        islands.forEach((island, groupId) => {
            const bucketIndices = [];
            
            // On extrait les indices réels des triangles de cet îlot
            for (let i = 0; i < island.length; i++) {
                const tId = island[i] * 3;
                bucketIndices.push(triangles[tId], triangles[tId + 1], triangles[tId + 2]);
            }

            concatenatedIndices = concatenatedIndices.concat(bucketIndices);

            // On déclare le groupe d'UV officiel (0, 1, 2, 3, 4...) basé sur l'îlot isolé
            this.groupId.push({ start:currentOffset, count:bucketIndices.length, matId:this.remapID(groupId) })
            
            //if(groupId > 0) this.groupNoSkin.push({ start:currentOffset-71856, count:bucketIndices.length, matId:this.remapID(groupId) })

            currentOffset += bucketIndices.length;
        });

        return Uint32Array.from(concatenatedIndices);
    }
   
    /** Declares the skin / non-skin draw groups for the textured mode. */
    _applyGroups(group) {

        this.geometry.clearGroups();
        group.forEach((group, materialIndex) => {
            this.geometry.addGroup( group.start, group.count, group.matId );
        });

    }

    _buildMaterialColors() {

        const model = this.model;
        const palette = MATERIAL_COLORS.map((c) => new THREE.Color(c));
        const colors = new Float32Array(model.numRenderVertices * 3);
        for (let v = 0; v < model.numRenderVertices; ++v) {
            const color = palette[model.materialId[this._sourceVertex(v)]] ?? palette[0];
            colors[v * 3] = color.r;
            colors[v * 3 + 1] = color.g;
            colors[v * 3 + 2] = color.b;
        }
        return colors;

    }

    _buildRegionColors() {

        const model = this.model;
        const regionCount = model.meta.regionNames.length;
        const palette = [
            new THREE.Color(0xffff00),// front

            new THREE.Color(0x00ff00),// sourcile gauche
            new THREE.Color(0xeeee00),// sourcile center
            new THREE.Color(0x0000ff),// sourcile droit

            new THREE.Color(0x00aa00),// tempe gauche
            new THREE.Color(0x0000aa),// tempe droite
            new THREE.Color(0x00ee00),// oeil gauche
            new THREE.Color(0x0000ee),// oeil froit
            new THREE.Color(0x00cc00),// joue gauche
            new THREE.Color(0x0000cc),// joue droite

            new THREE.Color(0xcccc00),// nez

            new THREE.Color(0x009900),// machoir back gauche
            new THREE.Color(0x000099),// machoir back droit

            new THREE.Color(0x007700),// cote nez gauche
            new THREE.Color(0x000077),// cote nez droit

            new THREE.Color(0x006600),// bouche gauche
            new THREE.Color(0x000066),// bouche droit
            new THREE.Color(0x888800),// bouche centre haut
            new THREE.Color(0x666600),// bouche centre bas
            new THREE.Color(0x444400),// menton
        ];

        /*for (let i = 4; i < regionCount; ++i) {
            palette.push(new THREE.Color().setHSL((i * 0.61803) % 1, 0.62, 0.55));
        }*/

        //console.log(palette, regionCount)
        const neutral = new THREE.Color('#6d6d70');
        const colors = new Float32Array(model.numRenderVertices * 3);
        for (let v = 0; v < model.numRenderVertices; ++v) {
            const id = model.regionId[this._sourceVertex(v)];
            const color = id === 255 ? neutral : palette[id];
            colors[v * 3] = color.r;
            colors[v * 3 + 1] = color.g;
            colors[v * 3 + 2] = color.b;
        }
        return colors;

    }

    _buildQuadEdgeIndex() {

        const quads = this.model.quads;
        const V = this.model.numVertices;
        const seen = new Set();
        const edges = [];
        for (let q = 0; q < quads.length; q += 4) {
            for (let k = 0; k < 4; ++k) {
                const a = quads[q + k];
                const b = quads[q + ((k + 1) % 4)];
                const key = a < b ? a * V + b : b * V + a;
                if (seen.has(key)) continue;
                seen.add(key);
                edges.push(a, b);
            }
        }
        return Uint16Array.from(edges);

    }

    /** Sends a status line to both the DOM panel and the spatial panels. */
    _emitStatus(text) {

        console.log(text)
        /*this.onStatus?.(text);
        this.spatialUI?.setStatus(text);*/
    }

    /** True once the model carries UVs and a texture has finished loading. */
    canShowTexture() {

        return this.model.hasUvs //&& !!this.textureMaterial.map;

    }

    /**
     * Rebuilds the render buffers after UVs arrive from a sidecar.
     *
     * The seam splits make the mesh a few hundred vertices longer, so the
     * position buffer is reallocated and the index, groups and vertex colors are
     * rebuilt around it. The wireframe shares the position attribute and has to
     * be repointed at the new one.
     */
    /*_rebuildForUvs() {

        const model = this.model;
        this.positionAttribute = new THREE.BufferAttribute(
            new Float32Array(model.numRenderVertices * 3),
            3
        );
        this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
        this.geometry.setAttribute('position', this.positionAttribute);
        this.wireframe.geometry.setAttribute('position', this.positionAttribute);
        this.geometry.setAttribute( 'uv',  new THREE.BufferAttribute(model.vertexUvs, 2) );
        // computeVertexNormals() reuses an existing normal attribute rather than
        // growing it, so the one sized for the pre-seam mesh would leave the new
        // duplicate vertices with no normal at all - a black line down every seam.
        this.geometry.deleteAttribute('normal');
        this.geometry.setAttribute( 'color', new THREE.BufferAttribute(this._buildMaterialColors(), 3)  );
        this._regionColors = null;
        this.fullIndex = new THREE.BufferAttribute(this._buildIndex(), 1);
        this.geometry.setIndex(this.fullIndex);
        this._applyGroups(this._skinIndexCount, this.fullIndex.count);
        // Reapply whatever component filtering was in effect.
        const hidden = this.visibleComponents.findIndex((visible) => !visible);
        if (hidden >= 0) this.setComponentVisible(hidden, false);
        if (this.materialMode === 'regions') this.setMaterialMode('regions');
        this.model.dirty = true;
        this._refreshGeometry();

    }*/

    /**
     * Makes sure the model has UVs, fetching the sidecar if the loaded container
     * predates them. Returns false with a status message if it cannot.
     */
    async ensureUvs() {

        if (this.model.hasUvs) return true;
        const urls = this.uvSidecarUrls ?? [];
        for (const url of urls) {
            try {
                if (await this.model.loadUvs(url)) {
                    //this._rebuildForUvs();
                    return true;
                }
            } catch (error) {
                console.warn(`No GNM UV data at ${url}:`, error.message);
            }
        }
        this._emitStatus(
            'No UV data for this head. Run tools/export_gnm_web.py to write ' +
            'gnm_head_uvs.bin next to the demo assets.'
        );
        return false;

    }

    /**
     * Gives the head her face as well as her skin.
     *
     * The sample portrait the face fitter already ships with is the same C2RMF
     * scan the texture was painted from, so fitting to it lands her proportions
     * and her expression under the matching texture. That needs the landmark
     * tracker, which is a sizeable download and wants a face to be detectable,
     * so the precomputed eye pose stays as the fallback.
     *
     * @return {!Promise<string>} 'fitted', 'posed', or 'none'.
     */
    async _applySkinLikeness() {

        if (this.faceFitter) {
            try {
                this._emitStatus(`Fitting the head to ${SAMPLE_IMAGE.name}...`);
                await this.faceFitter.fitImage(SAMPLE_IMAGE.url, SAMPLE_IMAGE.name);
                return 'fitted';
            } catch (error) {
                console.warn(`Could not fit ${SAMPLE_IMAGE.name}:`, error.message);
            }
        }
        return (await this._applySkinPose()) ? 'posed' : 'none';

    }

    /**
     * Applies the expression that ships with the texture, if there is one.
     *
     * The painted likeness can only go so far: GNM's neutral eyes are round and
     * wide, and the skin texture cannot cover the eyeballs, which are their own
     * mesh. So the texture tool solves for a small expression that hoods the
     * lids into almonds and writes it alongside the image. Identity and pose are
     * left alone - this only touches the expression sliders, and Neutral undoes
     * it.
     */
    async _applySkinPose() {

        for (const url of this.skinPoseUrls ?? []) {
            try {
                const response = await fetch(url);
                if (!response.ok) throw new Error(`${response.status}`);
                const pose = await response.json();
                const values = pose.expression;
                if (!Array.isArray(values)) throw new Error('no expression vector');
                if (values.length !== this.model.expressionDim) {
                    throw new Error(
                        `expression dim ${values.length} != ${this.model.expressionDim}`
                    );
                }
                this.model.setExpressionVector(values);
                this.onModelChanged?.();
                return true;
            } catch (error) {
                console.warn(`No GNM skin pose at ${url}:`, error.message);
            }
        }
        return false;

    }



  

    setMaterialMode( mode ) {

        //if (!this.materials[mode]) return;
        this.materialMode = mode;
        if (mode === 'regions' && !this._regionColors) {
            this._regionColors = new THREE.BufferAttribute(
                this._buildRegionColors(),
                3
            );
        }
        if (mode === 'regions') {
            this.geometry.setAttribute('color', this._regionColors);
        } else if (mode === 'studio' || mode === 'texture') {
            this.geometry.setAttribute(
                'color',
                new THREE.BufferAttribute(this._buildMaterialColors(), 3)
            );
        }
        // An array material makes three honour the draw groups, so only the skin
        // group samples the texture; a single material ignores them and covers the
        // whole mesh, which is what every other mode wants.
        this.mesh.material =
            mode === 'texture' ?
            this.matArray : this.materials[mode];

    }

    setWireframeVisible( visible ) {

        if(visible) this.addWireframeModel()
        else this.removeWireframeModel()

    }

    addWireframeModel(){

        if(this.wireframe) return

        const wireGeometry = new THREE.BufferGeometry();
        wireGeometry.setAttribute('position', this.positionAttribute );
        wireGeometry.setIndex( new THREE.BufferAttribute(this._buildQuadEdgeIndex(), 1) );
        this.wireframe = new THREE.LineSegments(
            wireGeometry,
            new THREE.LineBasicMaterial({ color: 0x30343c, transparent: true, opacity: 0.45 })
        );
        this.wireframe.frustumCulled = false;
        this.anchor.add(this.wireframe);

    }

    removeWireframeModel(){

        if(!this.wireframe) return
        this.anchor.remove(this.wireframe);
        this.wireframe.geometry.dispose()
        this.wireframe.material.dispose()
        this.wireframe = null;

    }

    setLandmarksVisible(visible) {

        //this.landmarkMesh.visible = visible;
        //if (visible) this._updateLandmarks();

    }

    setSkeletonVisible(visible) {

        if( this.useRealBone ){
            this.skeletonHelper.visible = visible;
        } else {
            this.skeletonGroup.visible = visible;
            if (visible) this._updateSkeleton();
        }

        

    }

    setComponentVisible( componentIndex, visible ) {

        if(componentIndex === 0 ) this.originalComponents[0] = visible;
        if(componentIndex === 1 ){ 
            this.originalComponents[1] = this.originalComponents[2] = visible;
        }
        if(componentIndex === 2 ){ 
            this.originalComponents[3] = this.originalComponents[4] = visible;
        }
        if(componentIndex === 4 ){ 
            this.originalComponents[5] = visible;
        }

        this.visibleComponents[componentIndex] = visible;
       
        

        if(this.materialMode === 'texture'){

            this.skinMaterial.visible = this.visibleComponents[0]
            this.skinMaterialInside.visible = this.visibleComponents[0]
            this.eyeInteriorMaterial.visible = this.visibleComponents[1]
            this.eyeExterior.visible = this.visibleComponents[1]
            this.teethMaterial.visible = this.visibleComponents[2]
            this.tongueMaterial.visible = this.visibleComponents[3]

        } else {

            const allVisible = this.visibleComponents.every(Boolean);

            if (allVisible) {
                this.geometry.setIndex( this.fullIndex );
                this._applyGroups(this.groupId);//this._skinIndexCount, this.fullIndex.count
                return;
            }

            // Filter the ordered index in place, keeping skin ahead of the rest so the
            // draw groups stay valid.
            const index = this.fullIndex.array;
            const { componentId,  materialId } = this.model;
            const skin = [];
            const rest = [];

            for (let t = 0; t < index.length; t += 3) {
                const source = this._sourceVertex(index[t]);
                if (!this.originalComponents[componentId[source]]) continue;
                const target = materialId[source] ? rest : skin;
                target.push(index[t], index[t + 1], index[t + 2]);
            }

            /*let group = this.groupId

            if(!this.originalComponents[0]){

                group = this.groupNoSkin


            }

            console.log(group)*/

            //this.tmpIndex = new THREE.BufferAttribute(this._buildIndex(), 1);

            this.geometry.setIndex(
                new THREE.BufferAttribute(Uint16Array.from(skin.concat(rest)), 1)
            );
            //this._applyGroups(group);//skin.length, skin.length + rest.length
        }

    }

    // ------------------------------------------------------------- sampling --

    sampleIdentity(genderWeights, ethnicityWeights, sigma, smooth = true) {

        const target = this.samplers.sampleIdentity(
            genderWeights,
            ethnicityWeights,
            sigma
        );
        this._applyIdentity(target, smooth);
        return target;

    }

    sampleRandomIdentity(sigma = 1) {

        this._applyIdentity(this.samplers.randomIdentity(sigma), true);

    }

    sampleExpression(classWeights, sigma, smooth = true) {

        const target = this.samplers.sampleExpression(classWeights, sigma);
        this._applyExpression(target, smooth);
        return target;

    }

    sampleRandomExpression(sigma = 1) {

        this._applyExpression(this.samplers.randomExpression(sigma), true);

    }

    resetToNeutral() {

        this.setExpressionTour(false);
        this.setIdentityMorph(false);
        this.model.resetExpression();
        this.model.resetPose();
        this._smoothedRotations.fill(0);
        this.onModelChanged?.();

    }

    /** Captures the full parameter state of the current face. */
    capturePreset() {

        const model = this.model;
        return {
            identity: Array.from(model.identity),
            expression: Array.from(model.expression),
            rotations: Array.from(model.rotations),
            translation: Array.from(model.translation),
        };

    }

    /**
     * Applies a captured/loaded preset. Stops any running animation drivers so
     * the loaded pose is not immediately overwritten.
     */
    applyPreset(preset, smooth = true) {

        this.setExpressionTour(false);
        this.setIdentityMorph(false);
        this.setPulseEnabled?.(false);

        const model = this.model;
        this._applyIdentity(Float32Array.from(preset.identity), smooth);
        this._applyExpression(Float32Array.from(preset.expression), smooth);

        const rotations = preset.rotations ?? [];
        for (let j = 0; j < model.numJoints; ++j) {
            const o = j * 3;
            model.setJointRotation(
                j,
                rotations[o] || 0,
                rotations[o + 1] || 0,
                rotations[o + 2] || 0
            );
        }
        this._smoothedRotations.set(model.rotations);
        const t = preset.translation ?? [];
        model.setTranslation(t[0] || 0, t[1] || 0, t[2] || 0);

        this.onModelChanged?.();

    }

    _applyIdentity(target, smooth) {

        this.morph = null;
        if (smooth) {
            this.model.beginIdentityBlend(target);
            this._idFade = { t:0 };
        } else {
            this.model.setIdentityVector(target);
        }
        this.onModelChanged?.();

    }

    _applyExpression(target, smooth) {

        this.tour = null;
        if (smooth) {
            this.model.beginExpressionBlend(target);
            this._exprFade = { t:0 };
        } else {
            this.model.setExpressionVector(target);
        }
        this.onModelChanged?.();

    }

    /**
     * Applies an identity solved from a photo or webcam frame.
     *
     * Stops the identity morph first: it owns the same blend slot, and leaving it
     * running would walk the fitted face back off within a second.
     *
     * @param {!Float32Array} identity Fitted coefficients.
     * @param {boolean=} smooth Crossfade rather than snap.
     */
    applyFittedIdentity(identity, smooth = true) {

        this.setIdentityMorph(false);
        this._applyIdentity(identity, smooth);
    
    }

    /**
     * Hands the head over to the face tracker.
     *
     * Every driver that writes the same channels is suspended, and the previous
     * settings are remembered so stopping the tracker gives the user back the
     * demo they had configured. Without this the tracked expression fights the
     * tour, and the camera-following gaze fights the tracked one.
     */
    beginFaceTracking() {

        if (this._preTrackingState) return;
        this._preTrackingState = {
            eyesFollowCamera: this.eyesFollowCamera,
            headFollowsCamera: this.headFollowsCamera,
            idleSway: this.idleSway,
            pulseEnabled: this.pulseEnabled,
        };
        this.setExpressionTour(false);
        this.setIdentityMorph(false);
        this.setPulseEnabled(false);
        this.eyesFollowCamera = false;
        this.headFollowsCamera = false;
        this.idleSway = false;
        this.faceTracking = true;

    }

    /** Restores the drivers suspended by `beginFaceTracking`. */
    endFaceTracking() {

        this.faceTracking = false;
        const previous = this._preTrackingState;
        if (!previous) return;
        this._preTrackingState = null;
        this.eyesFollowCamera = previous.eyesFollowCamera;
        this.headFollowsCamera = previous.headFollowsCamera;
        this.idleSway = previous.idleSway;
        this.setPulseEnabled(previous.pulseEnabled);
        // The tracker leaves the head wherever the last solved frame put it.
        this.model.resetPose();
        this._smoothedRotations.fill(0);
        this.onModelChanged?.();

    }

    /**
     * Drives the head from one solved frame.
     *
     * Written straight into the model rather than through the blend path: this
     * runs at camera rate, and a crossfade would lag every frame behind by its
     * own duration.
     *
     * @param {{expression: ?Float32Array, headRotation: ?Float32Array,
     *     gaze: ?{x: number, y: number}}} solution Channels to apply; a null
     *     channel is left alone.
     */
    applyTrackedFace({ expression, headRotation, gaze }) {

        const model = this.model;
        if (expression) {
            this._exprFade = null;
            this.tour = null;
            model.setExpressionVector(expression);
        }
        if (headRotation) {
            model.setJointRotation(
                HEAD_JOINT,
                headRotation[0],
                headRotation[1],
                headRotation[2]
            );
        }
        if (gaze) {
            // The camera-following gaze writes the same two joints every frame, so
            // leaving it on would silently undo the tracked one. Turning it off is
            // visible: the View tab's toggle is refreshed from the scene each frame.
            this.eyesFollowCamera = false;
            // Same convention as `_updateGaze`: the eye's forward is +z, so a target
            // to its +x is a rotation about +y and one above it is about -x.
            for (const joint of EYE_JOINTS) {
                model.setJointRotation(joint, -gaze.y, gaze.x, 0);
            }
            this._smoothedRotations.set(model.rotations);
        }
        // Notifying per frame would re-sync every built parameter slider — up to
        // 636 of them — at camera rate. The sliders are a readout here, not a
        // control, so they are refreshed a few times a second instead.
        const now = performance.now();
        if (now - this._lastTrackedNotify > TRACKED_SYNC_INTERVAL_MS) {
            this._lastTrackedNotify = now;
            this.onModelChanged?.();
        }
    }

    setExpressionTour(enabled) {

        this.tour = enabled ? {
            phase: 'fade',
            t: 0,
            classIndex: 0
        } : null;
        if (enabled) {
            this._startTourStep(0);
        } else {
            this._emitStatus('');
        }

    }

    setIdentityMorph(enabled) {

        this.morph = enabled ? { phase: 'fade', t: 0 } : null;
        if (enabled) {
            this.model.beginIdentityBlend(this.samplers.randomIdentity(1));
        }

    }

    setPulse(kind, index) {

        this.pulse = { kind, index, base: this._paramValue(kind, index) };
        this._pulseTime = 0;

    }

    setPulseEnabled(enabled) {

        if (!enabled && this.pulse) {
            this._setParamValue(this.pulse.kind, this.pulse.index, this.pulse.base);
            this.onModelChanged?.();
        }
        this.pulseEnabled = enabled;
        this._pulseTime = 0;
        if (enabled && this.pulse) {
            this.pulse.base = this._paramValue(this.pulse.kind, this.pulse.index);
        }

    }

    _paramValue(kind, index) {

        return kind === 'identity' ? this.model.identity[index] : this.model.expression[index];

    }

    _setParamValue(kind, index, value) {

        if (kind === 'identity') this.model.setIdentityParam(index, value);
        else this.model.setExpressionParam(index, value);

    }

    _startTourStep(classIndex) {

        const target = this.samplers.sampleExpression(classIndex, 0.85);
        this.model.beginExpressionBlend(target);
        this.tour = {
            phase: 'fade',
            t: 0,
            classIndex
        };
        const label = this.samplers.expressionClasses[classIndex].replace(
            /_/g,
            ' '
        );
        this._emitStatus(`expression tour — ${label}`);

    }

    _updateTour(dt) {

        const tour = this.tour;
        tour.t += dt;
        if (tour.phase === 'fade') {
            const t = Math.min(tour.t / TOUR_FADE_SECONDS, 1);
            this.model.setExpressionBlend(smoothstep(t));
            if (t >= 1) {
                tour.phase = 'hold';
                tour.t = 0;
            }
        } else if (tour.t >= TOUR_HOLD_SECONDS) {
            const next =
                (tour.classIndex + 1) % this.samplers.expressionClasses.length;
            this._startTourStep(next);
        }

    }

    _updateMorph(dt) {

        const morph = this.morph;
        morph.t += dt;
        if (morph.phase === 'fade') {
            const t = Math.min(morph.t / MORPH_FADE_SECONDS, 1);
            this.model.setIdentityBlend(smoothstep(t));
            if (t >= 1) {
                morph.phase = 'hold';
                morph.t = 0;
            }
        } else if (morph.t >= MORPH_HOLD_SECONDS) {
            this.model.beginIdentityBlend(this.samplers.randomIdentity(1));
            morph.phase = 'fade';
            morph.t = 0;
        }

    }

    _updatePulse(dt) {

        if (!this.pulseEnabled || !this.pulse) return;
        this._pulseTime += dt;
        const value = this.pulse.base + 2.3 * Math.sin(this._pulseTime * 2.6);
        this._setParamValue(this.pulse.kind, this.pulse.index, value);

    }

    _updateGaze(dt) {

        const camera = this.camera;
        if (!camera) return;
        const model = this.model;

        // Met à jour les positions/rotations monde dans le modèle si le skinning CPU est désactivé
        if (this.useRealBone) {
            model._computeJointTransforms();
        }

        const target = this._tmpTarget ?? (this._tmpTarget = new THREE.Vector3());
        camera.getWorldPosition(target);
        //console.log(target)
        //target.y-=0.1
        this.anchor.worldToLocal(target);

        const setLook = (jointIndex, parentIndex, maxAngle, rate) => {

            const jw = model.jointsWorld;
            const jx = jw[jointIndex * 3];
            const jy = jw[jointIndex * 3 + 1];
            const jz = jw[jointIndex * 3 + 2];
            if(jointIndex===1)target.y-=0.1
            let dx = target.x - jx;
            let dy = target.y - jy;
            let dz = target.z - jz;
            const length = Math.hypot(dx, dy, dz) || 1;
            dx /= length;
            dy /= length;
            dz /= length;
            // Direction in the parent joint's frame (rows of R^T are columns of R).
            const parentRotation = model.getJointWorldRotation(parentIndex);
            const lx =
                parentRotation[0] * dx +
                parentRotation[3] * dy +
                parentRotation[6] * dz;
            const ly =
                parentRotation[1] * dx +
                parentRotation[4] * dy +
                parentRotation[7] * dz;
            const lz =
                parentRotation[2] * dx +
                parentRotation[5] * dy +
                parentRotation[8] * dz;
            // Rotation taking +z to (lx, ly, lz): axis = z × d, angle = atan2.
            let axisX = -ly;
            let axisY = lx;
            const sinAngle = Math.hypot(axisX, axisY);
            let angle = Math.atan2(sinAngle, lz);
            if (sinAngle > 1e-6) {
                axisX /= sinAngle;
                axisY /= sinAngle;
            } else {
                axisX = 0;
                axisY = 0;
                angle = 0;
            }
            angle = Math.min(angle, maxAngle);
            const targetRx = axisX * angle;
            const targetRy = axisY * angle;
            const blend = 1 - Math.exp(-rate * dt);
            const o = jointIndex * 3;
            const smoothed = this._smoothedRotations;
            smoothed[o] += (targetRx - smoothed[o]) * blend;
            smoothed[o + 1] += (targetRy - smoothed[o + 1]) * blend;
            smoothed[o + 2] += (0 - smoothed[o + 2]) * blend;
            model.setJointRotation(jointIndex, smoothed[o], smoothed[o + 1], 0);

        };

        if (this.headFollowsCamera) setLook(1, 0, 45*torad, 4);//24
        if (this.eyesFollowCamera) {
            setLook(2, 1, 32*torad, 12);
            setLook(3, 1, 32*torad, 12);
        }

    }

    _updateIdleSway(time) {

        const sway = 0.05;
        this.model.setJointRotation(
            0,
            Math.sin(time * 0.53) * sway * 0.6,
            Math.sin(time * 0.31) * sway,
            Math.sin(time * 0.43) * sway * 0.35
        );

    }

    update(DT) {

        if(!this.ready) return

        const dt = Math.min( DT, 0.1) * this.animationSpeed || 0.016;
        this._time += dt;

        if (this.turntable) this.anchor.rotation.y += dt * 0.6;
        if (this.tour) this._updateTour(dt);
        if (this.morph) this._updateMorph(dt);
        if (this._idFade) {
            this._idFade.t += dt / 1.1;
            this.model.setIdentityBlend(smoothstep(Math.min(this._idFade.t, 1)));
            if (this._idFade.t >= 1) this._idFade = null;
        }
        if (this._exprFade) {
            this._exprFade.t += dt / 0.7;
            this.model.setExpressionBlend(smoothstep(Math.min(this._exprFade.t, 1)));
            if (this._exprFade.t >= 1) this._exprFade = null;
        }
        this._updatePulse(dt);
        if (this.idleSway) this._updateIdleSway(this._time);
        if (this.eyesFollowCamera || this.headFollowsCamera) this._updateGaze(dt);
        // After the drivers above, so a tracked face wins any channel they share.
        this.faceFitter?.tick();

        //this.spatialUI?.update();
        //if (this.model.dirty) this._refreshGeometry();

        // 1. Recalculer la géométrie UNIQUEMENT si l'identité ou l'expression a changé
        if (this.model.dirty) {
            this._refreshGeometry();
        } 
        // 2. Si seule la rotation/pose a bougé (ex: follow caméra), bouger UNIQUEMENT les bones !
        else if (this.useRealBone && this.model.poseDirty) {
            this._syncBonesFromModel();
            this.model.poseDirty = false;
        }

    }

    _refrestNormal() {

        // Guard the same trap as above: a normal attribute left over from a
        // smaller mesh is silently kept by computeVertexNormals, and the vertices
        // past its end render black.
        const stale = this.geometry.getAttribute('normal');
        if (stale && stale.count !== this.positionAttribute.count) {
            this.geometry.deleteAttribute('normal');
        }
        this.geometry.computeVertexNormals();

        const normals = this.geometry.getAttribute('normal');
        this.model.weldSeamNormals(normals.array);
        normals.needsUpdate = true;

       //this.geometry.computeTangents();

    }

    _refreshGeometry() {

        const start = performance.now();

        if (this.useRealBone) {
            // 1. Géométrie au repos (Template + Identité + Expression)
            this.model.computeBindPose(this.positionAttribute.array);
            
            // 2. Met à jour la Bind Pose des os (car l'identité a pu changer)
            this._updateBoneBindPositions();
            
            // 3. Applique les rotations/translations de la pose courante
            this._syncBonesFromModel();
            this.model.poseDirty = false;
        } else {
            // Mode historique : skinning calculé sur le CPU
            this.model.computeVertices(this.positionAttribute.array);
        }

        this.positionAttribute.needsUpdate = true;
        this._refrestNormal();
        this.geometry.boundingSphere = null;
        this.lastComputeMs = performance.now() - start;

    }

    _updateLandmarks() {

        const count = this.model.computeLandmarks(
            this.positionAttribute.array,
            this.landmarkPoints
        );
        const matrix = this._tmpMatrix ?? (this._tmpMatrix = new THREE.Matrix4());
        for (let l = 0; l < count; ++l) {
            matrix.makeTranslation(
                this.landmarkPoints[l * 3],
                this.landmarkPoints[l * 3 + 1],
                this.landmarkPoints[l * 3 + 2]
            );
            this.landmarkMesh.setMatrixAt(l, matrix);
        }
        this.landmarkMesh.instanceMatrix.needsUpdate = true;

    }

    _updateSkeleton() {

        const model = this.model;
        const joints = model.jointsWorld;
        const matrix = this._tmpMatrix ?? (this._tmpMatrix = new THREE.Matrix4());
        for (let j = 0; j < model.numJoints; ++j) {
            matrix.makeTranslation(
                joints[j * 3],
                joints[j * 3 + 1],
                joints[j * 3 + 2]
            );
            this.jointMesh.setMatrixAt(j, matrix);
        }
        this.jointMesh.instanceMatrix.needsUpdate = true;
        const bones = this.boneAttribute.array;
        let b = 0;
        for (let j = 1; j < model.numJoints; ++j) {
            const p = model.jointParents[j];
            bones[b++] = joints[p * 3];
            bones[b++] = joints[p * 3 + 1];
            bones[b++] = joints[p * 3 + 2];
            bones[b++] = joints[j * 3];
            bones[b++] = joints[j * 3 + 1];
            bones[b++] = joints[j * 3 + 2];
        }
        this.boneAttribute.needsUpdate = true;
        
    }

    exportOBJ() {

        const positions = this.positionAttribute.array;
        const normals = this.geometry.getAttribute('normal').array;
        const triangles = this.model.triangles;
        const lines = ['# GNM Head — exported from the XR Blocks GNM demo'];
        for (let v = 0; v < positions.length; v += 3) {
            lines.push(
                `v ${positions[v].toFixed(6)} ${positions[v + 1].toFixed(6)} ` +
                `${positions[v + 2].toFixed(6)}`
            );
        }
        for (let v = 0; v < normals.length; v += 3) {
            lines.push(
                `vn ${normals[v].toFixed(4)} ${normals[v + 1].toFixed(4)} ` +
                `${normals[v + 2].toFixed(4)}`
            );
        }
        for (let t = 0; t < triangles.length; t += 3) {
            const a = triangles[t] + 1;
            const b = triangles[t + 1] + 1;
            const c = triangles[t + 2] + 1;
            lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
        }
        return lines.join('\n');

    }

    async exportGLTF(binary = true) {

        const gltfExporter = new GLTFExporter();

        // 1. Sauvegarder l'état actuel (matériaux, attribut color, suivi caméra, rotations et translation)
        const originalMaterial = this.mesh.material;
        const originalColorAttr = this.geometry.getAttribute('color');
        const oldFollow = [this.eyesFollowCamera, this.headFollowsCamera];
        const savedRotations = Float32Array.from(this.model.rotations);
        const savedTranslation = Float32Array.from(this.model.translation);

        // 2. Forcer la position neutre sur le modèle ET synchroniser immédiatement les THREE.Bone
        this.eyesFollowCamera = false;
        this.headFollowsCamera = false;
        this.model.resetPose();

        if (this.useRealBone) {
            this._syncBonesFromModel();
            this.model.poseDirty = false;
        } else {
            this._refreshGeometry();
        }

        // Retirer temporairement 'color' pour ne pas teinter les textures
        if (originalColorAttr) {
            this.geometry.deleteAttribute('color');
        }

        // Remplacer les NodeMaterials par des MeshStandardMaterial lisibles par GLTFExporter
        if (this.materialMode === 'texture') {
            this.mesh.material = [
                new THREE.MeshStandardMaterial({
                    name: 'Skin',
                    map: this.skinMaterial.map,
                    normalMap: this.skinMaterial.normalMap,
                    normalScale: this.skinMaterial.normalScale,
                    roughnessMap: this.skinMaterial.roughnessMap,
                    roughness: 0.8,
                    metalness: 0.0
                }),
                new THREE.MeshStandardMaterial({
                    name: 'Teeth',
                    map: this.teethMaterial.map,
                    normalMap: this.teethMaterial.normalMap,
                    roughness: 0.3,
                    metalness: 0.0
                }),
                new THREE.MeshStandardMaterial({
                    name: 'Tongue',
                    map: this.tongueMaterial.map,
                    normalMap: this.tongueMaterial.normalMap,
                    roughness: 0.3,
                    metalness: 0.0
                }),
                new THREE.MeshStandardMaterial({
                    name: 'EyeInterior',
                    map: this.eyeInteriorMaterial.map,
                    normalMap: this.eyeInteriorMaterial.normalMap,
                    roughness: 0.2,
                    metalness: 0.0
                }),
                new THREE.MeshPhysicalMaterial({
                    name: 'EyeExterior',
                    roughness: 0.0,
                    metalness: 0.0,
                    transparent: true,
                    opacity: 0.15,
                    ior: 1.376
                }),
                new THREE.MeshStandardMaterial({
                    name: 'MouthInterior',
                    map: this.skinMaterial.map,
                    roughness: 0.9,
                    metalness: 0.0
                })
            ];
        }

        // 3. Exécuter l'exportation en Bind Pose neutre
        const options = {
            trs: true,
            onlyVisible: true,
            binary: binary,
            maxTextureSize: 2048
        };

        let result;
        try {
            const data = await gltfExporter.parseAsync(this.mesh, options);
            result = binary ? data : JSON.stringify(data, null, 2);
        } finally {
            // 4. Restaurer les matériaux, l'attribut color et la pose avant export
            if (Array.isArray(this.mesh.material)) {
                this.mesh.material.forEach(m => m.dispose());
            }
            this.mesh.material = originalMaterial;
            if (originalColorAttr) {
                this.geometry.setAttribute('color', originalColorAttr);
            }

            this.model.rotations.set(savedRotations);
            this.model.translation.set(savedTranslation);
            if (this.useRealBone) {
                this._syncBonesFromModel();
            }
            this.eyesFollowCamera = oldFollow[0];
            this.headFollowsCamera = oldFollow[1];
        }

        return result;

    }

    /*async exportGLTF() {

        this.geometry.deleteAttribute( 'color' )

        const gltfExporter = new GLTFExporter()
        const options = { trs: false, onlyVisible: true, binary: false, maxTextureSize: 2048 };
        const data = await gltfExporter.parseAsync( this.mesh, options )
        return JSON.stringify( data, null, 2 )

    }*/

    get jointLabels() {

        return JOINT_LABELS;

    }

}

function smoothstep(t) {

    return t * t * (3 - 2 * t);

}