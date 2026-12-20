import * as THREE from 'three/webgpu';
import { createGNMComputeNode } from './GNMComputePipeline.js';

// Supposons que "model" est votre instance chargée de GNMHeadModel

export class GNMHeadGPU {

    constructor( renderer, model ) {

        this.renderer = renderer

        const numVertices = model.numRenderVertices;

        // 1. Déclarations des Données en Float32Array pour le GPU
        // Note : Pour les bases quantifiées en int8, convertissez-les en Float32 au chargement pour simplifier le TSL
        const geometry = new THREE.BufferGeometry();

        // Création du Buffer de position de sortie qui alimentera directement le Mesh
        const positionBuffer = new THREE.StorageBufferAttribute( numVertices, 3 );
        geometry.setAttribute( 'position', positionBuffer );

        // Instanciation des attributs de stockage requis par notre TSL Node
        this.buffers = {
            template: new THREE.StorageBufferAttribute( model.template, 3 ),
            identityBasis: new THREE.StorageBufferAttribute( model.identityBasis, 1 ),
            identityScales: new THREE.StorageBufferAttribute( model.identityScales, 1 ),
            identityCoeffs: new THREE.StorageBufferAttribute( model.identity, 1 ), // Dynamique
            
            expressionBasis: new THREE.StorageBufferAttribute( model.expressionBasis, 1 ),
            expressionScales: new THREE.StorageBufferAttribute( model.expressionScales, 1 ),
            expressionCoeffs: new THREE.StorageBufferAttribute( model.expression, 1 ), // Dynamique

            skinningWeights: new THREE.StorageBufferAttribute( model.skinningWeights, 1 ),
            rotWorld: new THREE.StorageBufferAttribute( numVertices * 9, 1 ), // Rempli par l'arbre FK du CPU
            skinTrans: new THREE.StorageBufferAttribute( numVertices * 3, 1 ), // Rempli par le CPU
            positionOutput: positionBuffer
        };

        // 2. Variables de dimensions uniformes
        const uniforms = {
            numVertices: numVertices,
            identityDim: model.identityDim,
            expressionDim: model.expressionDim,
            numJoints: model.numJoints
        };

        // 3. Création et initialisation du Compute Node
        const computeNode = createGNMComputeNode( this.buffers, uniforms );
        this.computePipeline = this.renderer.createComputePipeline( computeNode );

        // Création du maillage standard Three.js
        const material = new THREE.MeshStandardMaterial( { color: 0x888888, wireframe: false } );
        this.mesh = new THREE.Mesh( geometry, material );
        
    }

    updateParams(){

        const buffers = this.buffers
        // Mettre à jour les buffers dynamiques légers modifiés par le CPU (sliders / cinématique)
        buffers.identityCoeffs.updateRange = { start: 0, count: model.identity.length };
        buffers.identityCoeffs.needsUpdate = true;

        buffers.expressionCoeffs.updateRange = { start: 0, count: model.expression.length };
        buffers.expressionCoeffs.needsUpdate = true;

        // Transférer les matrices de joints calculées par la fonction CPU `_computeJointTransforms()`
        buffers.rotWorld.copyArray( model._rotWorld );
        buffers.rotWorld.needsUpdate = true;

        buffers.skinTrans.copyArray( model._skinTrans );
        buffers.skinTrans.needsUpdate = true;

    }

    // --- Dans votre boucle d'animation standard (Render Loop) ---
    animate() {

        // 1. Mettre à jour la logique CPU légère (ex: FK des articulations via model._computeJointTransforms())
        // gnmModel.setExpressionParam(...) 
        // gnmModel._computeJointTransforms(); 
        
        // 2. Synchroniser les tableaux CPU avec les Storage Buffers WebGPU
        this.updateParams();

        // 3. Exécuter le Compute Shader sur le GPU
        this.renderer.compute( this.computePipeline );

        // 4. Rendu de la scène standard
       // renderer.render( scene, camera );

    }
}