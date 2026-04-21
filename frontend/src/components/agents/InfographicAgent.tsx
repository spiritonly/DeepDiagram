import { useEffect, useRef, useImperativeHandle, forwardRef, useState } from 'react';
import { useChatStore } from '../../store/chatStore';
import { cleanContent } from '../../lib/utils';
import * as AntVInfographic from '@antv/infographic';
import type { AgentRef, AgentProps } from './types';
import { AlertCircle } from 'lucide-react';

const Infographic: any = AntVInfographic.Infographic;

// Resource Loader for AntV Infographic
// Handles icon loading from Iconify and illustration loading from unDraw
const svgTextCache = new Map<string, string>();
const pendingRequests = new Map<string, Promise<string | null>>();

// @ts-ignore
if (AntVInfographic.registerResourceLoader) {
    // @ts-ignore
    AntVInfographic.registerResourceLoader(async (config: any) => {
        const { data, scene } = config;

        try {
            const key = `${scene}::${data}`;
            let svgText: string | null = null;

            // 1. Check cache
            if (svgTextCache.has(key)) {
                svgText = svgTextCache.get(key) || null;
            }
            // 2. Check if request is already in progress
            else if (pendingRequests.has(key)) {
                svgText = await pendingRequests.get(key) || null;
            }
            // 3. Make new request
            else {
                const fetchPromise = (async () => {
                    try {
                        let url;

                        if (scene === 'icon') {
                            // AntV Infographic passes icon name directly from DSL
                            // We need to prepend 'lucide/' for Iconify API
                            // Handle multiple formats:
                            // 1. "database" → "lucide/database"
                            // 2. "lucide:database" → "lucide/database" (legacy support)
                            // 3. "lucide/database" → "lucide/database" (already correct)
                            let iconPath = data;
                            
                            if (iconPath.includes(':')) {
                                // Legacy format: "lucide:database" → "lucide/database"
                                iconPath = iconPath.replace(':', '/');
                                console.log(`[Icon] Converted legacy format: "${data}" → "${iconPath}"`);
                            } else if (!iconPath.includes('/')) {
                                // Simple format: "database" → "lucide/database"
                                iconPath = `lucide/${iconPath}`;
                                console.log(`[Icon] Added prefix: "${data}" → "${iconPath}"`);
                            } else {
                                // Already correct format: "lucide/database"
                                console.log(`[Icon] Using path as-is: "${data}"`);
                            }
                            
                            url = `https://api.iconify.design/${iconPath}.svg`;
                            console.log(`[Icon] Loading icon: "${data}" from ${url}`);
                        } else if (scene === 'illus') {
                            url = `https://raw.githubusercontent.com/balazser/undraw-svg-collection/refs/heads/main/svgs/${data}.svg`;
                            console.log(`[Illus] Loading illustration: "${data}" from ${url}`);
                        } else {
                            console.warn(`[Resource] Unknown scene type: "${scene}" for data: "${data}"`);
                            return null;
                        }

                        const response = await fetch(url, { referrerPolicy: 'no-referrer' });

                        if (!response.ok) {
                            console.error(`[Resource] HTTP ${response.status}: Failed to load ${url}`);
                            return null;
                        }

                        const text = await response.text();
                        console.log(`[Resource] Loaded successfully: "${data}" (${text.length} bytes)`);

                        if (!text || !text.trim().startsWith('<svg')) {
                            console.error(`[Resource] Invalid SVG content from ${url}: ${text.substring(0, 100)}`);
                            return null;
                        }

                        svgTextCache.set(key, text);
                        return text;
                    } catch (fetchError) {
                        console.error(`[Resource] Failed to fetch resource ${key}:`, fetchError);
                        return null;
                    }
                })();

                pendingRequests.set(key, fetchPromise);

                try {
                    svgText = await fetchPromise;
                } catch (error) {
                    pendingRequests.delete(key);
                    console.error(`Error loading resource ${key}:`, error);
                    return null;
                } finally {
                    pendingRequests.delete(key);
                }
            }

            if (!svgText) return null;

            // @ts-ignore
            return AntVInfographic.loadSVGResource(svgText);
        } catch (error) {
            console.error('Unexpected error in resource loader:', error);
            return null;
        }
    });
}

export const InfographicAgent = forwardRef<AgentRef, AgentProps>(({ content }, ref) => {
    const { isStreamingCode } = useChatStore();
    let currentCode = cleanContent(content);
    // Fix double-escaped newlines from LLM output
    if (currentCode.includes('\\n') && !currentCode.includes('\n')) {
        currentCode = currentCode.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
    }
    const containerRef = useRef<HTMLDivElement>(null);
    const infographicRef = useRef<any>(null);
    const [error, setError] = useState<string | null>(null);
    const [activeBlockIndex, setActiveBlockIndex] = useState(0);
    const [blocks, setBlocks] = useState<string[]>([]);

    // Split content into multiple infographic blocks
    useEffect(() => {
        if (!currentCode) {
            setBlocks([]);
            return;
        }

        let dslContent = currentCode.trim();
        // Robust Markdown code block stripping
        const codeBlockRegex = /```(?:\w+)?\n([\s\S]*?)```/g;
        const matches = [...dslContent.matchAll(codeBlockRegex)];

        let extracted = "";
        if (matches.length > 0) {
            extracted = matches.map(m => m[1].trim()).join('\n\n');
        } else {
            extracted = dslContent;
        }

        // Split by 'infographic' keyword at the start of a line
        // Use simpler approach: split by newline followed by 'infographic '
        const splitBlocks = extracted
            .split(/\n(?=infographic )/)
            .map(b => b.trim())
            .filter(b => b.startsWith('infographic'));

        // Debug: log parsed blocks
        console.log('[Infographic] Parsed blocks:', splitBlocks.length, splitBlocks.map(b => b.substring(0, 50)));

        // Update active index to follow the latest block during streaming
        if (isStreamingCode && splitBlocks.length > blocks.length) {
            setActiveBlockIndex(splitBlocks.length - 1);
        }

        setBlocks(splitBlocks);

        // Reset index if out of bounds (safety) - clamp to last valid index instead of resetting to 0
        if (!isStreamingCode && splitBlocks.length > 0) {
            if (activeBlockIndex >= splitBlocks.length) {
                setActiveBlockIndex(splitBlocks.length - 1);
            }
        }
    }, [currentCode, isStreamingCode, blocks.length, activeBlockIndex]);

    useImperativeHandle(ref, () => ({
        handleDownload: async (type: 'png' | 'svg') => {
            if (!infographicRef.current) return;
            const filename = `deepdiagram-infographic-${new Date().getTime()}`;

            try {
                if (type === 'svg') {
                    // Get SVG content from the container
                    const svgElement = containerRef.current?.querySelector('svg');
                    if (svgElement) {
                        const svgData = new XMLSerializer().serializeToString(svgElement);
                        const blob = new Blob([svgData], { type: 'image/svg+xml' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `${filename}.svg`;
                        a.click();
                        URL.revokeObjectURL(url);
                    }
                } else {
                    // PNG export via canvas
                    const svgElement = containerRef.current?.querySelector('svg');
                    if (svgElement) {
                        const svgData = new XMLSerializer().serializeToString(svgElement);
                        const canvas = document.createElement('canvas');
                        const ctx = canvas.getContext('2d');
                        const img = new Image();

                        const svgBlob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
                        const url = URL.createObjectURL(svgBlob);

                        img.onload = () => {
                            canvas.width = img.width * 2;
                            canvas.height = img.height * 2;
                            ctx?.scale(2, 2);
                            ctx?.drawImage(img, 0, 0);

                            const pngUrl = canvas.toDataURL('image/png');
                            const a = document.createElement('a');
                            a.href = pngUrl;
                            a.download = `${filename}.png`;
                            a.click();
                            URL.revokeObjectURL(url);
                        };
                        img.src = url;
                    }
                }
            } catch (e) {
                console.error('Export failed:', e);
            }
        }
    }));

    useEffect(() => {
        const activeBlock = blocks[activeBlockIndex];
        if (!activeBlock || !containerRef.current) {
            if (infographicRef.current) {
                infographicRef.current.destroy();
                infographicRef.current = null;
            }
            return;
        }

        // Debug: log current state
        console.log('[Infographic] Rendering effect triggered:', {
            hasBlock: !!activeBlock,
            hasContainer: !!containerRef.current,
            blockLength: activeBlock?.length,
            blockPreview: activeBlock?.substring(0, 100)
        });

        // 如果实例不存在，或者容器内容被意外清空，则重新创建
        if (!infographicRef.current) {
            try {
                const instance = new Infographic({
                    container: containerRef.current,
                    width: '100%',
                    height: '100%',
                });
                infographicRef.current = instance;
                console.log('[Infographic] Instance created');
            } catch (e) {
                console.error('[Infographic] Failed to create instance:', e);
                setError(e instanceof Error ? e.message : 'Failed to create infographic instance');
                return;
            }
        }

        const infographic = infographicRef.current;

        /**
         * Pre-process DSL to fix common issues before rendering
         * This is a safety net for LLM-generated content that doesn't follow the spec
         */
        function preprocessDSL(dsl: string): string {
            let processed = dsl;
            
            console.log('[Preprocess] Original DSL length:', dsl.length);
            
            // Fix 1: Convert "lucide:icon" → "icon" (remove prefix)
            const beforeIconColon = processed.split('\n').filter(l => l.includes('icon lucide:')).length;
            processed = processed.replace(/icon\s+lucide:([a-zA-Z0-9-_]+)/g, 'icon $1');
            const afterIconColon = processed.split('\n').filter(l => l.includes('icon lucide:')).length;
            console.log(`[Preprocess] Fixed ${beforeIconColon - afterIconColon} lucide:icon patterns`);
            
            // Fix 2: Convert "lucide/icon" → "icon" (remove prefix)
            const beforeIconSlash = processed.split('\n').filter(l => l.includes('icon lucide/')).length;
            processed = processed.replace(/icon\s+lucide\/([a-zA-Z0-9-_]+)/g, 'icon $1');
            const afterIconSlash = processed.split('\n').filter(l => l.includes('icon lucide/')).length;
            console.log(`[Preprocess] Fixed ${beforeIconSlash - afterIconSlash} lucide/icon patterns`);
            
            // Fix 3: Remove unknown fields that might confuse AntV parser (badge, color, etc.)
            // These fields are not in the official spec for relation templates
            const unknownFields = ['badge', 'color'];
            unknownFields.forEach(field => {
                const beforeCount = processed.split('\n').filter(l => l.trim().startsWith(field + ' ')).length;
                processed = processed.replace(new RegExp(`\\s+${field}\\s+[^\\n]+`, 'g'), '');
                const afterCount = processed.split('\n').filter(l => l.trim().startsWith(field + ' ')).length;
                if (beforeCount - afterCount > 0) {
                    console.log(`[Preprocess] Removed ${beforeCount - afterCount} "${field}" fields (not supported)`);
                }
            });
            
            // Fix 4: Ensure label comes before id in nodes (CRITICAL for AntV)
            // Match: "- id xxx label yyy" → "- label yyy\n      id xxx"
            const idBeforeLabelPattern = /-\s+id\s+(\S+)\s+label\s+([^\n]+)/g;
            const idBeforeLabelMatches = (processed.match(idBeforeLabelPattern) || []).length;
            processed = processed.replace(idBeforeLabelPattern, '- label $2\n      id $1');
            console.log(`[Preprocess] Fixed ${idBeforeLabelMatches} nodes with id before label`);
            
            // Fix 5: Ensure ALL nodes have label field, even if id is present
            // This is a workaround for AntV parser bug where it might ignore label if id comes first
            // We'll add a comment marker before each node to ensure proper parsing
            processed = processed.replace(/-\s+label\s+([^\n]+)/g, '- #NODE# label $1');
            processed = processed.replace(/#NODE#\s*/g, '');
            
            // Log all icon values after processing
            const icons = processed.match(/icon\s+([a-zA-Z0-9-_]+)/g) || [];
            console.log('[Preprocess] Icons after fix:', icons);
            
            // Log first few nodes to verify structure
            const nodeLines = processed.split('\n').filter(l => l.includes('label') || l.includes('id'));
            console.log('[Preprocess] First 10 node-related lines:', nodeLines.slice(0, 10));
            
            console.log('[Preprocess] Final DSL preview:');
            console.log(processed.split('nodes')[1]?.split('relations')[0]?.substring(0, 300));
            
            return processed;
        }

        const renderAsync = async () => {
            try {
                setError(null);

                // Pre-process DSL to fix common issues
                const processedDSL = preprocessDSL(activeBlock);
                
                // Debug: log the full DSL content being rendered
                console.log('[Infographic] === ORIGINAL DSL ===');
                console.log(activeBlock);
                console.log('[Infographic] === PROCESSED DSL ===');
                console.log(processedDSL);
                console.log('[Infographic] === DSL END ===');

                // Try rendering with DSL string first
                // If that doesn't work, we'll convert to object format
                const result = infographic.render(processedDSL);

                console.log('[Infographic] Render successful:', result);
                
                // Log node count for debugging
                try {
                    const options = infographic.getOptions();
                    if (options && options.data) {
                        const nodeCount = options.data.nodes?.length || options.data.items?.length || 0;
                        console.log(`[Infographic] Parsed ${nodeCount} nodes from DSL`);
                        
                        // Check if labels are present
                        if (options.data.nodes) {
                            options.data.nodes.forEach((node: any, idx: number) => {
                                console.log(`[Infographic] Node ${idx}: label="${node.label}", id="${node.id}"`);
                            });
                        }
                    }
                } catch (e) {
                    console.warn('[Infographic] Could not get options:', e);
                }

                // Only report success when not streaming
                if (!isStreamingCode) {
                    useChatStore.getState().reportSuccess();
                }
            } catch (e) {
                console.error("[Infographic] Render error:", e);
                const msg = e instanceof Error ? e.message : "Failed to render infographic";
                if (!isStreamingCode) {
                    setError(msg);
                    useChatStore.getState().reportError(msg);
                }
            }
        };

        renderAsync();
    }, [blocks, activeBlockIndex, isStreamingCode]);

    return (
        <div className="w-full h-full relative bg-white flex flex-col items-center justify-center">
            {error ? (
                <div className="flex flex-col items-center justify-center p-8 text-center max-w-md">
                    <div className="p-4 bg-red-50 rounded-full mb-4">
                        <AlertCircle className="w-8 h-8 text-red-500" />
                    </div>
                    <p className="text-base font-semibold text-slate-800 mb-2">Infographic Render Failed</p>
                    <p className="text-sm text-slate-600 mb-6">{error}</p>
                    <button
                        onClick={() => window.dispatchEvent(new CustomEvent('deepdiagram-retry', {
                            detail: {
                                index: useChatStore.getState().messages.length - 1,
                                error: error
                            }
                        }))}
                        className="px-6 py-2.5 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-slate-800 transition-colors shadow-sm"
                    >
                        Try Regenerating
                    </button>
                </div>
            ) : (
                <div className="w-full h-full flex flex-col">
                    <div ref={containerRef} className="flex-1 w-full min-h-0" />

                    {blocks.length > 1 && (
                        <div className="h-12 border-t border-slate-100 flex items-center justify-center gap-4 bg-slate-50/50">
                            <div className="flex items-center gap-1.5 p-1 bg-white rounded-lg border border-slate-200 shadow-sm">
                                {blocks.map((_, idx) => (
                                    <button
                                        key={idx}
                                        onClick={() => setActiveBlockIndex(idx)}
                                        className={`w-6 h-6 rounded flex items-center justify-center text-xs font-medium transition-all ${activeBlockIndex === idx
                                            ? 'bg-slate-900 text-white shadow-md'
                                            : 'text-slate-500 hover:bg-slate-100'
                                            }`}
                                    >
                                        {idx + 1}
                                    </button>
                                ))}
                            </div>
                            <span className="text-[10px] text-slate-400 font-medium tracking-wider uppercase">
                                Page {activeBlockIndex + 1} of {blocks.length}
                            </span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}); 