import {
  Injectable,
  NestMiddleware,
  UnauthorizedException,
  ForbiddenException,
  Logger,
  Inject,
} from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Order } from './entities/order.entity';
import {
  parse,
  Kind,
  DocumentNode,
  FragmentDefinitionNode,
  OperationDefinitionNode,
  SelectionSetNode,
  ValueNode,
} from 'graphql';

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AuthMiddleware.name);

  constructor(
    @InjectRepository(Order)
    private readonly orderRepository: Repository<Order>,
    @Inject('AUTH_HTTP_SERVICE') private readonly authHttpService: any,
  ) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const apiKey = req.headers['x-api-key'] as string | undefined;
    const authHeader = req.headers['authorization'] as string | undefined;

    let credential = '';
    if (apiKey) {
      credential = apiKey;
    } else if (authHeader?.startsWith('Bearer ')) {
      credential = authHeader.slice(7);
    }

    if (!credential) {
      throw new UnauthorizedException('Missing authentication credential');
    }

    // AUTHZ_ENFORCEMENT=resolver: aqui solo se autentica la credencial. La autorizacion
    // por objeto se decide en DataResolver, sobre la operacion que realmente se ejecuta.
    if (process.env.AUTHZ_ENFORCEMENT === 'resolver') {
      const authn = await this.authHttpService.validate({
        credential,
        action: 'query',
        resource: 'Order',
      });
      if (!authn.isValid) {
        throw new UnauthorizedException(authn.error || 'Unauthorized');
      }
      (req as any).user = authn;
      (req as any).credential = credential;
      next();
      return;
    }

    // AUTHZ_ENFORCEMENT=ast: la decision se sigue tomando antes de ejecutar la consulta, pero
    // sobre el arbol sintactico del documento (el mismo analizador que usa el motor GraphQL),
    // autorizando cada campo raiz y denegando cuando no se conoce al propietario.
    if (process.env.AUTHZ_ENFORCEMENT === 'ast') {
      await this.authorizeParsed(req, credential);
      next();
      return;
    }

    const { action, resource, extractedId, customerId } = this.parseGraphQLBody(
      req.body as Record<string, unknown>,
    );

    let resourceOwnerId: string | undefined;

    if (action === 'mutation' && resource === 'Order' && customerId) {
      resourceOwnerId = customerId;
      this.logger.debug(`BOLA check: createOrder -> owner ${resourceOwnerId}`);
    } else if (resource === 'Order' && extractedId) {
      const order = await this.orderRepository.findOne({
        where: { orderId: extractedId },
        select: { orderId: true, customerId: true },
      });
      if (order?.customerId) {
        resourceOwnerId = order.customerId;
        this.logger.debug(`BOLA check: order ${extractedId} -> owner ${resourceOwnerId}`);
      }
    }

    const payload = await this.authHttpService.validate({
      credential,
      action,
      resource,
      resourceOwnerId,
    });

    if (!payload.isValid) {
      const isForbidden =
        payload.error?.toLowerCase().includes('forbidden') ||
        payload.error?.toLowerCase().includes('rbac') ||
        payload.error?.toLowerCase().includes('abac') ||
        payload.error?.toLowerCase().includes('only');

      if (isForbidden) {
        throw new ForbiddenException(payload.error || 'Forbidden');
      }
      throw new UnauthorizedException(payload.error || 'Unauthorized');
    }

    (req as any).user = payload;
    next();
  }

  // Convierte una respuesta negativa de ms-auth en 401 (credencial) o 403 (politica).
  private reject(payload: { error?: string }): never {
    const e = payload?.error?.toLowerCase() || '';
    if (e.includes('forbidden') || e.includes('rbac') || e.includes('abac') || e.includes('only')) {
      throw new ForbiddenException(payload.error || 'Forbidden');
    }
    throw new UnauthorizedException(payload?.error || 'Unauthorized');
  }

  // Variante AUTHZ_ENFORCEMENT=ast. Cada operacion del cuerpo (tambien si llega un lote) se analiza
  // con graphql-js. Para cada campo raiz, incluidos alias y fragmentos, se obtiene el tipo de
  // operacion del arbol y el identificador del argumento, este escrito como literal o en una
  // variable de cualquier nombre. Se pide a ms-auth una decision por cada par (operacion,
  // propietario); si el propietario no puede determinarse, se deniega.
  private async authorizeParsed(req: Request, credential: string): Promise<void> {
    const bodies = Array.isArray(req.body) ? req.body : [req.body];
    const checks: Array<{ action: string; owner: string | null }> = [];
    for (const b of bodies) {
      const fields = this.rootFields(b as Record<string, unknown>);
      if (!fields) continue; // documento invalido: el motor lo rechazara sin ejecutar nada
      for (const f of fields) {
        if (f.name.startsWith('__')) continue; // introspeccion: la gobierna la configuracion del servidor
        if (f.name === 'getOrder') {
          let owner: string | null = null;
          if (f.orderId) {
            const order = await this.orderRepository.findOne({
              where: { orderId: f.orderId },
              select: { orderId: true, customerId: true },
            });
            owner = order?.customerId ?? null;
          }
          checks.push({ action: f.action, owner });
        } else if (f.name === 'createOrder') {
          checks.push({ action: f.action, owner: f.customerId ?? null });
        } else {
          checks.push({ action: f.action, owner: null }); // campo raiz no contemplado por la politica
        }
      }
    }

    // Sin campos que autorizar (introspeccion o documento invalido): solo se autentica.
    if (checks.length === 0) {
      const authn = await this.authHttpService.validate({ credential, action: 'query', resource: 'Order' });
      if (!authn.isValid) this.reject(authn);
      (req as any).user = authn;
      return;
    }

    let last: any;
    const seen = new Set<string>();
    for (const c of checks) {
      const key = `${c.action}|${c.owner}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (c.owner === null) {
        // Se autentica primero para devolver 401 ante una credencial invalida; luego se deniega.
        const authn = await this.authHttpService.validate({ credential, action: c.action, resource: 'Order' });
        if (!authn.isValid) this.reject(authn);
        throw new ForbiddenException('Access denied: resource owner unknown');
      }
      last = await this.authHttpService.validate({
        credential,
        action: c.action,
        resource: 'Order',
        resourceOwnerId: c.owner,
      });
      if (!last.isValid) this.reject(last);
    }
    (req as any).user = last;
  }

  // Campos raiz de la operacion que se ejecutara, con el tipo de operacion segun el arbol
  // sintactico y los argumentos resueltos. Devuelve null si el documento no puede analizarse.
  private rootFields(body: Record<string, unknown>): Array<{
    name: string;
    action: string;
    orderId?: string;
    customerId?: string;
  }> | null {
    let doc: DocumentNode;
    try {
      doc = parse(String(body?.query ?? ''));
    } catch {
      return null;
    }
    const variables = (body?.variables as Record<string, unknown>) || {};
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const d of doc.definitions) if (d.kind === Kind.FRAGMENT_DEFINITION) fragments.set(d.name.value, d);
    let ops = doc.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
    const opName = body?.operationName as string | undefined;
    if (opName) ops = ops.filter((o) => o.name?.value === opName);

    const out: Array<{ name: string; action: string; orderId?: string; customerId?: string }> = [];
    for (const op of ops) {
      const defaults: Record<string, unknown> = {};
      for (const v of op.variableDefinitions || []) {
        if (v.defaultValue && v.defaultValue.kind === Kind.STRING) defaults[v.variable.name.value] = v.defaultValue.value;
      }
      const value = (node?: ValueNode): string | undefined => {
        if (!node) return undefined;
        if (node.kind === Kind.STRING) return node.value;
        if (node.kind === Kind.VARIABLE) {
          const v = variables[node.name.value] ?? defaults[node.name.value];
          return typeof v === 'string' ? v : undefined;
        }
        return undefined;
      };
      const visited = new Set<string>();
      const walk = (set: SelectionSetNode): void => {
        for (const sel of set.selections) {
          if (sel.kind === Kind.FIELD) {
            const arg = (n: string) => value(sel.arguments?.find((a) => a.name.value === n)?.value);
            out.push({ name: sel.name.value, action: op.operation, orderId: arg('order_id'), customerId: arg('customer_id') });
          } else if (sel.kind === Kind.INLINE_FRAGMENT) {
            walk(sel.selectionSet);
          } else if (sel.kind === Kind.FRAGMENT_SPREAD && !visited.has(sel.name.value)) {
            visited.add(sel.name.value);
            const f = fragments.get(sel.name.value);
            if (f) walk(f.selectionSet);
          }
        }
      };
      walk(op.selectionSet);
    }
    return out;
  }

  private parseGraphQLBody(body: Record<string, unknown>): {
    action: string;
    resource: string;
    extractedId?: string;
    customerId?: string;
  } {
    const queryString = (body?.query as string) || '';

    const isMutation = queryString.trim().startsWith('mutation');
    const action = isMutation ? 'mutation' : 'query';

    let resource = 'Order';
    if (/getOrder|createOrder|order/i.test(queryString)) resource = 'Order';
    else if (/product/i.test(queryString)) resource = 'Product';
    else if (/customer/i.test(queryString)) resource = 'Customer';
    else if (/seller/i.test(queryString)) resource = 'Seller';

    let extractedId: string | undefined;
    if (body.variables && ((body.variables as any).order_id || (body.variables as any).orderId)) {
      extractedId = (body.variables as any).order_id || (body.variables as any).orderId;
    } else {
      const idMatch = queryString.match(/order_ids*:s*["']([^"']+)["']/i) || queryString.match(/orderIds*:s*["']([^"']+)["']/i);
      if (idMatch?.[1]) {
        extractedId = idMatch[1];
      }
    }

    let customerId: string | undefined;
    if (body.variables && ((body.variables as any).customer_id || (body.variables as any).customerId)) {
      customerId = (body.variables as any).customer_id || (body.variables as any).customerId;
    } else {
      const customerMatch = queryString.match(/customer_ids*:s*["']([^"']+)["']/i) || queryString.match(/customerIds*:s*["']([^"']+)["']/i);
      if (customerMatch?.[1]) {
        customerId = customerMatch[1];
      }
    }

    return { action, resource, extractedId, customerId };
  }
}
