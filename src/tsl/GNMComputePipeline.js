import { 
    Fn, 
    float, 
    vec3, 
    mat3, 
    int, 
    instanceIndex, 
    storage, 
    attribute, 
    mul, 
    add 
} from 'three/tsl';

/**
 * Génère le shader de calcul TSL pour le GNM
 * @param {Object} buffers Dictionnaires des buffers d'attributs/données
 * @param {Object} uniforms Uniforms contenant les dimensions dynamiques
 */
export function createGNMComputeNode( buffers, uniforms ) {

    // 1. Déclarations des Storage Buffers (Read-only pour les inputs)
    const uTemplate = storage( buffers.template, 'vec3', buffers.template.count );
    const uIdentityBasis = storage( buffers.identityBasis, 'float', buffers.identityBasis.count );
    const uIdentityScales = storage( buffers.identityScales, 'float', buffers.identityScales.count );
    const uIdentityCoeffs = storage( buffers.identityCoeffs, 'float', buffers.identityCoeffs.count );

    const uExpressionBasis = storage( buffers.expressionBasis, 'float', buffers.expressionBasis.count );
    const uExpressionScales = storage( buffers.expressionScales, 'float', buffers.expressionScales.count );
    const uExpressionCoeffs = storage( buffers.expressionCoeffs, 'float', buffers.expressionCoeffs.count );

    const uSkinningWeights = storage( buffers.skinningWeights, 'float', buffers.skinningWeights.count );
    const uRotWorld = storage( buffers.rotWorld, 'mat3', buffers.rotWorld.count );
    const uSkinTrans = storage( buffers.skinTrans, 'vec3', buffers.skinTrans.count );
    
    // Le buffer cible où le GPU va écrire la géométrie finale
    const outputVertices = storage( buffers.positionOutput, 'vec3', buffers.positionOutput.count );

    // 2. Définition de la fonction de calcul GPU (TSL)
    const computeShader = Fn( () => {

        const vIdx = instanceIndex; // Index global du thread (ID du sommet actuel)
        
        // Initialisation du sommet de base avec le template (x, y, z)
        const bindPosition = vec3( uTemplate.element( vIdx ) ).element( 'xyz' );
        
        // --- Accumulation de la Base Identity ---
        const idSum = vec3( 0.0 ).toVar();
        for ( let i = 0; i < uniforms.identityDim; i++ ) {
            const coeff = uIdentityCoeffs.element( i );
            // Si le coefficient est non nul (optimisation locale TSL)
            if ( coeff.notEqual( 0.0 ) ) {
                const scale = uIdentityScales.element( i );
                const factor = coeff.mul( scale );
                
                // Offset dans le gros tableau plat index * (numVertices * 3) + vIdx * 3
                const stride = uniforms.numVertices;
                const baseOffset = int( i ).mul( stride ).add( vIdx );
                
                // Extraction du déplacement 3D
                const basisX = uIdentityBasis.element( baseOffset.mul( 3 ).add( 0 ) );
                const basisY = uIdentityBasis.element( baseOffset.mul( 3 ).add( 1 ) );
                const basisZ = uIdentityBasis.element( baseOffset.mul( 3 ).add( 2 ) );
                
                idSum.addAssign( vec3( basisX, basisY, basisZ ).mul( factor ) );
            }
        }
        
        // --- Accumulation de la Base Expression ---
        const exprSum = vec3( 0.0 ).toVar();
        for ( let i = 0; i < uniforms.expressionDim; i++ ) {
            const coeff = uExpressionCoeffs.element( i );
            if ( coeff.notEqual( 0.0 ) ) {
                const scale = uExpressionScales.element( i );
                const factor = coeff.mul( scale );
                
                const stride = uniforms.numVertices;
                const baseOffset = int( i ).mul( stride ).add( vIdx );
                
                const basisX = uExpressionBasis.element( baseOffset.mul( 3 ).add( 0 ) );
                const basisY = uExpressionBasis.element( baseOffset.mul( 3 ).add( 1 ) );
                const basisZ = uExpressionBasis.element( baseOffset.mul( 3 ).add( 2 ) );
                
                exprSum.addAssign( vec3( basisX, basisY, basisZ ).mul( factor ) );
            }
        }

        // Position finale dans l'espace d'ancrage (Bind Pose)
        const finalBindPos = vec3( bindPosition.add( idSum ).add( exprSum ) ).toVar();

        // --- Application du Linear Blend Skinning (LBS) ---
        const worldPos = vec3( 0.0 ).toVar();
        
        for ( let j = 0; j < uniforms.numJoints; j++ ) {
            // Poids = weights[j * numVertices + vIdx]
            const weightIndex = int( j ).mul( uniforms.numVertices ).add( vIdx );
            const w = uSkinningWeights.element( weightIndex );
            
            if ( w.notEqual( 0.0 ) ) {
                const R = mat3( uRotWorld.element( j ) );
                const t = vec3( uSkinTrans.element( j ) );
                
                // Formule : R_world * p_bind + t_world_skinning
                const transformed = R.mul( finalBindPos ).add( t );
                worldPos.addAssign( transformed.mul( w ) );
            }
        }

        // 3. Écriture dans le Storage Buffer de sortie
        outputVertices.element( vIdx ).assign( worldPos );

    } );

    // Retourne le node compute prêt à être dispatché
    return computeShader();

}