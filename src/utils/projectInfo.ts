import * as fs from 'fs';
import * as path from 'path';
import { parseDocument, Document, Scalar, isMap, isScalar, isSeq } from 'yaml';

/**
 * Per-project metadata lives in a small YAML file in the project's root:
 *
 *   # .project-info.yml
 *   tags:
 *     - freelance
 *     - paid
 *
 * Only `tags` is managed by the extension; any other keys and comments are kept.
 */
const INFO_FILE_NAMES = ['.project-info.yml', '.project-info.yaml'];

/**
 * Path of the project's info file if one exists, otherwise undefined.
 */
function findInfoFile(projectPath: string): string | undefined {
    for (const name of INFO_FILE_NAMES) {
        const filePath = path.join(projectPath, name);
        if (fs.existsSync(filePath)) {
            return filePath;
        }
    }
    return undefined;
}

/**
 * Turn whatever the user typed (or the file holds) into a clean tag list:
 * trimmed, without a leading '#', no empty entries, no case-insensitive duplicates.
 */
export function cleanTags(values: unknown[]): string[] {
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const value of values) {
        if (typeof value !== 'string' && typeof value !== 'number') {
            continue;
        }
        const tag = String(value).trim().replace(/^#+/, '').trim();
        const key = tag.toLowerCase();
        if (tag && !seen.has(key)) {
            seen.add(key);
            tags.push(tag);
        }
    }
    return tags;
}

/**
 * Parse tags typed in an input box: "freelance, paid #client" -> [freelance, paid, client].
 */
export function normalizeTags(input: string): string[] {
    return cleanTags(input.split(/[,\s]+/));
}

/**
 * Read the project's tags. Never throws: a missing or invalid file means no tags.
 */
export function readProjectTags(projectPath: string): string[] {
    const filePath = findInfoFile(projectPath);
    if (!filePath) {
        return [];
    }
    try {
        const doc = parseDocument(fs.readFileSync(filePath, 'utf8'));
        if (doc.errors.length > 0) {
            console.warn(`Invalid YAML in ${filePath}:`, doc.errors[0].message);
            return [];
        }
        const data = doc.toJS();
        const tags = data && typeof data === 'object' ? data.tags : undefined;
        return Array.isArray(tags) ? cleanTags(tags) : [];
    } catch (error) {
        console.warn(`Could not read ${filePath}:`, error);
        return [];
    }
}

/**
 * Write the project's tags, keeping any other keys and comments in the file.
 * Creates .project-info.yml when needed, and deletes the file when clearing the
 * tags leaves it empty. Throws if the file can't be parsed or written.
 */
export function writeProjectTags(projectPath: string, tags: string[]): void {
    const existingPath = findInfoFile(projectPath);
    const filePath = existingPath || path.join(projectPath, INFO_FILE_NAMES[0]);

    let doc: Document;
    if (existingPath) {
        doc = parseDocument(fs.readFileSync(existingPath, 'utf8'));
        if (doc.errors.length > 0) {
            const reason = doc.errors[0].message.split('\n')[0].replace(/:\s*$/, '');
            throw new Error(`${path.basename(existingPath)} is not valid YAML: ${reason}`);
        }
        const data = doc.toJS();
        if (data !== null && data !== undefined && (typeof data !== 'object' || Array.isArray(data))) {
            throw new Error(`${path.basename(existingPath)} must be a YAML mapping (key: value)`);
        }
        if (data === null || data === undefined) {
            // Empty file (maybe only comments): start a fresh mapping, keep the header comment.
            const comment = doc.commentBefore;
            doc = new Document({});
            doc.commentBefore = comment;
        }
    } else {
        doc = new Document({});
    }

    if (tags.length > 0) {
        setTags(doc, tags);
    } else {
        deleteTags(doc);
    }

    const remaining = doc.toJS();
    const isEmpty = !remaining || Object.keys(remaining).length === 0;
    if (isEmpty) {
        if (doc.commentBefore) {
            // Only comments left: keep them rather than writing an empty "{}" mapping
            const commentLines = doc.commentBefore.split('\n').map(line => `#${line}`);
            fs.writeFileSync(filePath, commentLines.join('\n') + '\n', 'utf8');
        } else if (existingPath) {
            fs.unlinkSync(existingPath);
        }
        return;
    }

    fs.writeFileSync(filePath, doc.toString(), 'utf8');
}

/**
 * Set the tags list. An existing list is updated in place so tags that stay keep
 * their comments, and the list keeps its style (block "- a" or flow "[a, b]").
 */
function setTags(doc: Document, tags: string[]): void {
    const existing = doc.get('tags', true);
    if (!isSeq(existing)) {
        doc.set('tags', tags);
        return;
    }
    const nodesByTag = new Map<string, Scalar>();
    for (const item of existing.items) {
        if (isScalar(item)) {
            nodesByTag.set(String(item.value).toLowerCase(), item);
        }
    }
    existing.items = tags.map(tag => {
        const node = nodesByTag.get(tag.toLowerCase());
        if (node) {
            node.value = tag;
            return node;
        }
        return doc.createNode(tag);
    });
}

/**
 * Remove the tags key. A comment written above it (such as a header comment at
 * the top of the file) moves to the next key, or to the document.
 */
function deleteTags(doc: Document): void {
    const map = doc.contents;
    if (!isMap(map)) {
        return;
    }
    const index = map.items.findIndex(pair => isScalar(pair.key) && pair.key.value === 'tags');
    if (index === -1) {
        return;
    }
    const key = map.items[index].key;
    const comment = isScalar(key) ? key.commentBefore : undefined;
    map.items.splice(index, 1);

    if (comment) {
        const nextKey = map.items[index]?.key;
        if (isScalar(nextKey)) {
            nextKey.commentBefore = nextKey.commentBefore ? `${comment}\n${nextKey.commentBefore}` : comment;
        } else {
            doc.commentBefore = doc.commentBefore ? `${doc.commentBefore}\n${comment}` : comment;
        }
    }
}
